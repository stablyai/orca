import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import type { AgentSessionTurnCompletion } from '#shared/agent-session/view/agent-session-turn-completion-wire'
import {
  onStructuredAgentSessionHostChanged,
  getStructuredAgentSessionHost
} from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { Bot } from '#shared/bot-types'
import { botOfHomeWorkspace } from '#shared/bots/workspaces/bot-homes'
import {
  botModelRelayBackupSetups,
  botModelRelayEffectiveSetup,
  botModelRelayPrimarySetup,
  type BotModelRelay,
  type RelaySlot,
  type RelaySlotSetup
} from '#shared/bots/bot-model-relay'
import type { RelayFailureClassification } from '#shared/bots/bot-model-relay-failure'
import {
  clearRelayCooldown,
  type BotModelRelayRuntimeState
} from '#shared/bots/bot-model-relay-state'
import {
  applyRelayConfigStateUpdate,
  reconcileRelayOverrideWithBot
} from './bot-model-relay-override-state'
import type { BotModelRelayStore } from './bot-model-relay-store'
import type { BotModelRelayController } from './bot-model-relay-controller'
import { getBotModelRelayController, setBotModelRelayController } from './bot-model-relay-registry'
import type {
  BotModelRelayControllerDeps,
  RelayClaim,
  RelayContinuationSend
} from './bot-model-relay-controller-support'

export abstract class BotModelRelayControllerBase {
  protected readonly store: BotModelRelayStore
  protected readonly now: () => number
  protected readonly queues = new Map<string, Promise<void>>()
  protected readonly claims = new Map<string, RelayClaim>()
  protected readonly nextSends = new Map<string, RelayContinuationSend>()
  protected readonly processed = new Set<string>()
  /** Chats seen working, by bot: a switch back waits until all of them rest. */
  protected readonly workingChats = new Map<string, Set<string>>()
  protected hostUnsub: (() => void) | null = null
  protected hostListenerUnsub: (() => void) | null = null
  protected timer: ReturnType<typeof setTimeout> | undefined
  protected disposed = false

  constructor(protected readonly deps: BotModelRelayControllerDeps) {
    this.store = deps.store
    this.now = deps.now ?? Date.now
  }

  start(): void {
    if (this.disposed) {
      return
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the concrete leaf subclass is started.
    setBotModelRelayController(this as unknown as BotModelRelayController)
    this.attachHost()
    const watch = this.deps.watchHost ?? onStructuredAgentSessionHostChanged
    this.hostListenerUnsub = watch(() => this.attachHost())
    this.store.setChangeListener(() => this.syncTimer())
    this.syncTimer()
  }

  protected syncTimer(): void {
    clearTimeout(this.timer)
    this.timer = undefined
    if (this.disposed) {
      return
    }
    const wakeAt = this.store.nextWakeAt()
    if (wakeAt === null) {
      return
    }
    const rawDelay = Math.max(25, wakeAt - this.now())
    const delay =
      this.deps.tickMs !== undefined ? Math.min(rawDelay, Math.max(25, this.deps.tickMs)) : rawDelay
    this.timer = setTimeout(() => {
      this.timer = undefined
      void (async () => {
        try {
          await this.tick()
        } finally {
          this.syncTimer()
        }
      })()
    }, delay)
    this.timer.unref?.()
  }

  dispose(): void {
    this.disposed = true
    this.store.setChangeListener(null)
    clearTimeout(this.timer)
    this.timer = undefined
    this.hostUnsub?.()
    this.hostUnsub = null
    this.hostListenerUnsub?.()
    this.hostListenerUnsub = null
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: compares the same leaf instance that start() registered.
    if ((getBotModelRelayController() as unknown) === this) {
      setBotModelRelayController(null)
    }
  }

  protected hostNow(): StructuredAgentSessionHost | null {
    return this.deps.host ? this.deps.host() : getStructuredAgentSessionHost()
  }

  protected attachHost(): void {
    this.hostUnsub?.()
    this.hostUnsub = null
    const host = this.hostNow()
    if (!host || this.disposed || typeof host.subscribeTurnCompletions !== 'function') {
      return
    }
    void this.store.hydrate().then((merged) => {
      if (merged && !this.disposed) {
        this.emitChanged()
        this.syncTimer()
        void this.reconcileActiveSlots()
      }
    })
    this.hostUnsub = host.subscribeTurnCompletions({
      id: 'bot-model-relay',
      emit: (event) => {
        if (event.type === 'end') {
          this.hostUnsub?.()
          this.hostUnsub = null
          return
        }
        if (event.type !== 'completion') {
          return
        }
        try {
          this.onCompletion(event.completion)
        } catch (error) {
          this.warn('completion relay handling failed', error)
        }
      },
      onObserved: (sessionId, running) => {
        try {
          this.onObserved(sessionId, running)
        } catch (error) {
          this.warn('relay observation failed', error)
        }
      }
    })
  }

  protected warn(message: string, error?: unknown): void {
    if (this.deps.log) {
      this.deps.log(message, error)
      return
    }
    console.warn(`[bots] model relay: ${message}`, error ?? '')
  }

  protected emitChanged(botId?: string): void {
    this.deps.onStateChanged?.(botId)
  }

  protected botById(botId: string): Bot | undefined {
    return this.deps.bots().find((bot) => bot.id === botId)
  }

  protected botOfSession(sessionId: string, host: StructuredAgentSessionHost | null): Bot | null {
    if (!host) {
      return null
    }
    const record = host.deps.store.getRecord(sessionId)
    return botOfHomeWorkspace(this.deps.bots(), record?.location.workspaceId)
  }

  /** State and config the Bot Home reads. */
  read(botId: string): { config: BotModelRelay | null; state: BotModelRelayRuntimeState } {
    const bot = this.botById(botId)
    return {
      config: bot?.modelRelay ?? null,
      state: bot ? this.normalizedState(bot, this.store.get(botId)) : this.store.get(botId)
    }
  }

  protected normalizedState(bot: Bot, state: BotModelRelayRuntimeState): BotModelRelayRuntimeState {
    if (state.activeSlot === 1) {
      return state
    }
    return botModelRelayBackupSetups(bot.modelRelay, true).some(
      (slot) => slot.slot === state.activeSlot
    )
      ? state
      : { ...state, activeSlot: 1, switchback: undefined }
  }

  /** Setup a bot's new chats and existing chats should run on now. */
  effectiveSetup(bot: Bot): { setup: RelaySlotSetup; activeSlot: RelaySlot } {
    if (!bot.modelRelay) {
      return { setup: botModelRelayPrimarySetup(bot), activeSlot: 1 }
    }
    const state = this.normalizedState(bot, this.store.get(bot.id))
    return botModelRelayEffectiveSetup(bot, state.activeSlot)
  }

  readState(botId: string): BotModelRelayRuntimeState {
    return this.store.get(botId)
  }

  /** Called after a bot record edit (primary model/agent) changed. */
  primaryChanged(botId: string): void {
    if (this.disposed) {
      return
    }
    void this.serialize(botId, async () => {
      const bot = this.botById(botId)
      if (!bot) {
        return
      }
      const now = this.now()
      this.store.update(botId, (current) =>
        reconcileRelayOverrideWithBot(
          bot,
          { ...clearRelayCooldown(current, 1), revision: current.revision + 1 },
          now
        )
      )
      this.emitChanged(botId)
      await this.evaluateSwitchbackLocked(botId, now)
      if (this.store.get(botId).activeSlot === 1) {
        await this.syncActiveSlotChange(botId, 1, 1)
      }
    }).catch((error: unknown) => this.warn('primary model change handling failed', error))
  }

  /** Applies an edited relay chain (or null to remove it). */
  setConfig(
    botId: string,
    modelRelay: BotModelRelay | null,
    previousRelay: BotModelRelay | null | undefined
  ): Promise<{ config: BotModelRelay | null; state: BotModelRelayRuntimeState }> {
    return this.serialize(botId, async () => {
      const bot = this.botById(botId)
      if (!bot) {
        throw new Error('bot_not_found')
      }
      const now = this.now()
      const nextBot: Bot = { ...bot }
      if (modelRelay) {
        nextBot.modelRelay = modelRelay
      } else {
        delete nextBot.modelRelay
      }
      this.store.update(botId, (current) =>
        applyRelayConfigStateUpdate(nextBot, current, modelRelay, previousRelay, now)
      )
      this.emitChanged(botId)
      await this.evaluateSwitchbackLocked(botId, now)
      const { activeSlot } = this.store.get(botId)
      const backupOf = (relay: BotModelRelay | null | undefined) =>
        JSON.stringify(relay?.backups.find((backup) => backup.slot === activeSlot))
      if (activeSlot > 1 && backupOf(modelRelay) !== backupOf(previousRelay)) {
        await this.syncActiveSlotChange(botId, activeSlot, activeSlot)
      }
      return {
        config: (this.botById(botId) ?? nextBot).modelRelay ?? null,
        state: this.store.get(botId)
      }
    })
  }

  protected serialize<T>(botId: string, operation: () => Promise<T>): Promise<T> {
    return runKeyedSerializedOperation(this.queues, botId, operation)
  }

  protected abstract onCompletion(completion: AgentSessionTurnCompletion): void
  protected abstract onObserved(sessionId: string, running: boolean): void
  protected abstract noteWorkingChat(botId: string, sessionId: string): void
  protected abstract noteTakenOverTurn(sessionId: string, running: boolean): void
  protected abstract evaluateSwitchbackLocked(botId: string, now: number): Promise<void>
  protected abstract relayLocked(
    botId: string,
    sessionId: string,
    failedTurnId: string,
    classification: RelayFailureClassification,
    at: number
  ): Promise<void>
  protected abstract syncActiveSlotChange(
    botId: string,
    from: RelaySlot,
    to: RelaySlot
  ): Promise<void>
  protected abstract sendContinuation(args: {
    bot: Bot
    sessionId: string
    failedTurnId: string
    failedItemId?: string
    target: RelaySlotSetup
    at: number
  }): Promise<{ kind: 'ok'; send: RelayContinuationSend } | { kind: 'refused'; detail: string }>
  protected abstract appendAuditRow(
    host: StructuredAgentSessionHost,
    sessionId: string,
    clientMessageId: string,
    text: string,
    tone?: 'warning'
  ): Promise<void>
  protected abstract allFailedLocked(
    botId: string,
    sessionId: string,
    failedTurnId: string,
    fromSlot: RelaySlot,
    classification: RelayFailureClassification,
    at: number
  ): Promise<void>
  abstract tick(now?: number): Promise<void>
  abstract reconcileActiveSlots(): Promise<void>
}

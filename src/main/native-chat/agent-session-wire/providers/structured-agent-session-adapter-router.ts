import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import type { StructuredAgentSessionAtRestCommands } from '../options/structured-agent-session-at-rest-commands'
import type { AgentChatPermissionChoice } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import type { AgentSessionJournalIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentSessionExecutionLocation } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentSessionAdapter as Adapter } from './structured-agent-session-adapter'
import type { StructuredAgentSessionAcquisitionReceipt } from '../startup/structured-agent-session-startup-attempt-contract'
import type {
  StructuredAgentRegistration,
  StructuredAgentRegistry
} from './structured-agent-registry'

import {
  acknowledgeSessionRouteRelease,
  acquireSessionRoute,
  releaseSessionRoute,
  routeInterruptTurn,
  routeSupportsTurnInterrupt,
  stopSessionRoute,
  type SessionRoute
} from './structured-agent-session-acquisition-route'

export class StructuredAgentSessionAdapterRouter implements Adapter {
  private readonly routes = new Map<string, SessionRoute>()
  private allAdaptersClosed = false
  private closePromise: Promise<void> | null = null

  constructor(
    private readonly agents: StructuredAgentRegistry,
    private readonly closeAdapters: () => Promise<void>,
    private readonly extraAdapters?: () => readonly Adapter[]
  ) {}

  supportsCreate = (location: AgentSessionExecutionLocation, agent: string): boolean =>
    this.agents.registration(agent)?.adapter.supportsLocation?.(location) ?? false

  supportsLocation = (location: AgentSessionExecutionLocation): boolean =>
    this.adapters().some((adapter) => adapter.supportsLocation?.(location) ?? false)

  /** Closure is permanent; late acquisition must never reopen routing to closed adapters. */
  async acquire(input: Parameters<Adapter['acquire']>[0]) {
    if (this.allAdaptersClosed) {
      throw new Error('structured session adapter router is closed')
    }
    const registration = this.requireAgent(input.identity)
    return acquireSessionRoute(input, registration, this.routes, () => this.allAdaptersClosed)
  }

  async releaseAcquisition(input: { sessionId: string }): Promise<boolean> {
    return releaseSessionRoute(input, this.routes, () => this.allAdapters())
  }

  open: Adapter['open'] = (input) => this.owner(input.sessionId).open(input)

  dispatch: Adapter['dispatch'] = (input) => this.owner(input.sessionId).dispatch(input)

  permissionModeRequiresAcquisition = (
    sessionId: string,
    mode: AgentChatPermissionChoice
  ): boolean | undefined =>
    this.liveOwnerOrNull(sessionId)?.permissionModeRequiresAcquisition?.(sessionId, mode)

  launchAccountKey = (id: string) => this.liveOwnerOrNull(id)?.launchAccountKey?.(id) ?? null
  launchAuthRetired = (id: string) => this.liveOwnerOrNull(id)?.launchAuthRetired?.(id) === true
  launchAuthSwitched = (id: string) => this.liveOwnerOrNull(id)?.launchAuthSwitched?.(id) ?? false

  applyPermissionMode: NonNullable<Adapter['applyPermissionMode']> = (input) =>
    this.liveOwnerOrNull(input.sessionId)?.applyPermissionMode?.(input) ?? Promise.resolve()

  permissionPickedWhileStarting: NonNullable<Adapter['permissionPickedWhileStarting']> = (input) =>
    this.liveOwnerOrNull(input.sessionId)?.permissionPickedWhileStarting?.(input)

  runningPermissionMode = (id: string) => this.liveOwnerOrNull(id)?.runningPermissionMode?.(id)

  permissionModeRefusedByPolicy: NonNullable<Adapter['permissionModeRefusedByPolicy']> = (id, m) =>
    this.liveOwnerOrNull(id)?.permissionModeRefusedByPolicy?.(id, m)

  permissionModePickRefused: NonNullable<Adapter['permissionModePickRefused']> = (id, m) =>
    this.liveOwnerOrNull(id)?.permissionModePickRefused?.(id, m)

  settlePermissionTransition: NonNullable<Adapter['settlePermissionTransition']> = (i) =>
    this.liveOwnerOrNull(i.sessionId)?.settlePermissionTransition?.(i) ?? Promise.resolve(true)

  settlesPermissionTransition: NonNullable<Adapter['settlesPermissionTransition']> = (id) =>
    this.liveOwnerOrNull(id)?.settlePermissionTransition !== undefined

  permissionReplacementUnverifiable: NonNullable<Adapter['permissionReplacementUnverifiable']> = (
    id
  ) => this.liveOwnerOrNull(id)?.permissionReplacementUnverifiable?.(id) ?? false

  /** Session support may narrow the owner’s declared rewind, never widen it. */
  rewindSupport: NonNullable<Adapter['rewindSupport']> = (sessionId, agent) => {
    const owner = this.capabilityOwner(sessionId, agent)
    return isBotGroupMemberSession(sessionId) || !owner?.definition.capabilities.rewind
      ? { supported: false, reason: 'unsupported' }
      : owner.definition.capabilities.portableRewind
        ? { supported: true, portable: true }
        : (owner.adapter.rewindSupport?.(sessionId) ?? { supported: true })
  }

  prepareRewind: NonNullable<Adapter['prepareRewind']> = (input) =>
    this.owner(input.sessionId).prepareRewind?.(input) ??
    Promise.resolve({ ok: false, reason: 'unsupported' })

  rewind: NonNullable<Adapter['rewind']> = (input) =>
    this.owner(input.sessionId).rewind?.(input) ??
    Promise.resolve({ ok: false, reason: 'unsupported' })

  forkForRewind: NonNullable<Adapter['forkForRewind']> = (input) =>
    this.capabilityOwner(input.record.sessionId, input.record.provider)?.adapter.forkForRewind?.(
      input
    ) ?? Promise.resolve({ ok: false, reason: 'unsupported' })

  /** Routed by the record's agent so a chat at rest still reaches its adapter. */
  nameProviderConversation: NonNullable<Adapter['nameProviderConversation']> = (input) =>
    this.capabilityOwner(
      input.record.sessionId,
      input.record.provider
    )?.adapter.nameProviderConversation?.(input)

  stopProviderNaming = (): void =>
    this.allAdapters().forEach((adapter) => adapter.stopProviderNaming?.())

  // Every adapter, so a session still starting hears it; only one that holds the session acts.
  promptSuggestionInterestChanged = (sessionId: string, wanted: boolean): void => {
    for (const adapter of this.allAdapters()) {
      adapter.promptSuggestionInterestChanged?.(sessionId, wanted)
    }
  }

  renameProviderSession: NonNullable<Adapter['renameProviderSession']> = (input) =>
    this.capabilityOwner(
      input.record.sessionId,
      input.record.provider
    )?.adapter.renameProviderSession?.(input) ?? Promise.resolve()

  recoverRewind: NonNullable<Adapter['recoverRewind']> = (input) =>
    this.owner(input.sessionId).recoverRewind?.(input) ??
    Promise.resolve({ ok: false, reason: 'unsupported' })

  compact: NonNullable<Adapter['compact']> = (input) => {
    const compact = this.owner(input.sessionId).compact
    if (!compact) {
      throw new Error('Compaction is unavailable for this provider.')
    }
    return compact(input)
  }

  cancelTurn: Adapter['cancelTurn'] = (input) => this.owner(input.sessionId).cancelTurn(input)
  supportsTurnInterrupt: NonNullable<Adapter['supportsTurnInterrupt']> = (id, agent) =>
    routeSupportsTurnInterrupt(this.capabilityOwner(id, agent)?.adapter, id, agent)
  interruptTurn: NonNullable<Adapter['interruptTurn']> = (input) =>
    routeInterruptTurn(this.liveOwnerOrNull(input.sessionId), input)

  changeThreadGoal: NonNullable<Adapter['changeThreadGoal']> = (input) =>
    this.owner(input.sessionId).changeThreadGoal?.(input) ??
    Promise.resolve({ ok: false, rejected: 'Goals are unavailable for this provider.' })

  stopBackgroundTasks: NonNullable<Adapter['stopBackgroundTasks']> = (input) =>
    this.owner(input.sessionId).stopBackgroundTasks?.(input) ??
    Promise.resolve({ cancelled: false })

  backgroundTaskStops = (id: string) => this.live(id)?.backgroundTaskStops?.(id)

  private live = (id: string) => this.liveOwnerOrNull(id)
  usageLimitWork = (id: string) => this.live(id)?.usageLimitWork?.(id)
  usageLimitResetRead = (id: string, turnItemId: string) =>
    this.live(id)?.usageLimitResetRead?.(id, turnItemId)
  holdsDispatch = (id: string) => this.live(id)?.holdsDispatch?.(id) ?? false
  confirmIdle = (id: string) => this.live(id)?.confirmIdle?.(id)
  awaitsSchedule = (id: string, now: number, anyTime?: boolean) =>
    !!this.live(id)?.awaitsSchedule?.(id, now, anyTime)
  reconcileStaleChildWork = (id: string) => !!this.live(id)?.reconcileStaleChildWork?.(id)
  relayOpenWork = (id: string, run: boolean) => this.live(id)?.relayOpenWork?.(id, run) ?? null
  liveTurnId = (id: string) => this.live(id)?.liveTurnId?.(id)
  promptCacheClock = (id: string) => this.live(id)?.promptCacheClock?.(id) ?? null
  pendingReplay = (id: string) => this.live(id)?.pendingReplay?.(id)
  keptLaunchOutgrown = (id: string, outdated: boolean, owes: () => Promise<boolean>) =>
    this.live(id)?.keptLaunchOutgrown?.(id, outdated, owes)
  requiresCliUpgradeRestart = (
    id: string,
    fence: number,
    owes: () => Promise<boolean>,
    model?: string
  ) => this.live(id)?.requiresCliUpgradeRestart?.(id, fence, owes, model) ?? false
  /** Routed by the record's agent: a chat just reopened asks before its kept agent attaches. */
  newerCliInstalled: NonNullable<Adapter['newerCliInstalled']> = async (chat, saved) =>
    (await this.capabilityOwner(chat.sessionId, chat.provider)?.adapter.newerCliInstalled?.(
      chat,
      saved
    )) ?? false
  noteCliUpdated = (id: string) => this.live(id)?.noteCliUpdated?.(id)
  steeringMode = (id: string) => this.live(id)?.steeringMode?.(id)
  takesMailNow = (id: string) => !!this.live(id)?.takesMailNow?.(id)
  takesSendNow = (id: string) => !!this.live(id)?.takesSendNow?.(id)
  queueBoundaryState = (id: string) => this.live(id)?.queueBoundaryState?.(id)
  requiresModelTransitionRestart: NonNullable<Adapter['requiresModelTransitionRestart']> = (i) =>
    this.live(i.sessionId)?.requiresModelTransitionRestart?.(i) ?? false
  capturePendingOutput: Adapter['capturePendingOutput'] = (i) =>
    this.live(i.sessionId)?.capturePendingOutput?.(i)
  heldSends = (id: string) => this.live(id)?.heldSends?.(id)
  holdsLiveProviderProcess = (id: string, gen: string): boolean =>
    this.live(id)?.holdsLiveProviderProcess?.(id, gen) ?? false

  // A start's owner outlives its route: exit acknowledgment may drop the route while the owner
  // still reads its ending, so both calls reach the adapters by exact generation, not by route.
  startupEnding = (sessionId: string, acquisitionGeneration: string) =>
    this.allAdapters()
      .map((adapter) => adapter.startupEnding?.(sessionId, acquisitionGeneration))
      .find((ending) => ending !== undefined)

  endedBeforeAcquire = (sessionId: string, generation: string): boolean =>
    this.allAdapters().some((each) => each.endedBeforeAcquire?.(sessionId, generation))

  retireStartup = (sessionId: string, acquisitionGeneration: string): void =>
    this.allAdapters().forEach((adapter) =>
      adapter.retireStartup?.(sessionId, acquisitionGeneration)
    )

  awaitStoppedRequestEnd = async (sessionId: string, stoppedAt: number) =>
    this.liveOwnerOrNull(sessionId)?.awaitStoppedRequestEnd?.(sessionId, stoppedAt)

  routePromptCancel: NonNullable<Adapter['routePromptCancel']> = (input) =>
    this.liveOwnerOrNull(input.sessionId)?.routePromptCancel?.(input)

  dismissPrompt: NonNullable<Adapter['dismissPrompt']> = async (input) =>
    this.owner(input.sessionId).dismissPrompt?.(input)

  readCommands = (id: string) => this.liveOwnerOrNull(id)?.readCommands?.(id)
  commandsPending = (id: string, includeRecovery?: boolean) =>
    this.liveOwnerOrNull(id)?.commandsPending?.(id, includeRecovery)
  refreshCommands = async (id: string) => this.liveOwnerOrNull(id)?.refreshCommands?.(id)

  atRestCommands: StructuredAgentSessionAtRestCommands = {
    read: (record) =>
      this.agents.registration(record.provider)?.adapter.atRestCommands?.read(record),
    snapshot: (record) =>
      this.agents.registration(record.provider)?.adapter.atRestCommands?.snapshot?.(record) ?? {
        commandsPending: false
      },
    settled: async (record, budgetMs, independent) => {
      const source = this.agents.registration(record.provider)?.adapter.atRestCommands
      return source?.settled ? source.settled(record, budgetMs, independent) : source?.read(record)
    },
    onChange: (listener) => {
      const stops = this.adapters().flatMap((adapter) =>
        adapter.atRestCommands ? [adapter.atRestCommands.onChange(listener)] : []
      )
      return () => stops.forEach((stop) => stop())
    }
  }

  answerPrompt: Adapter['answerPrompt'] = (input) => this.owner(input.sessionId).answerPrompt(input)

  setOption: Adapter['setOption'] = (input) => this.owner(input.sessionId).setOption(input)

  canSetOptionWhileIdle: Adapter['canSetOptionWhileIdle'] = (input) =>
    this.liveOwnerOrNull(input.sessionId)?.canSetOptionWhileIdle?.(input) === true
  noteModelPick: Adapter['noteModelPick'] = (i) => this.live(i.sessionId)?.noteModelPick?.(i)
  captureMessageSteeringInputs: Adapter['captureMessageSteeringInputs'] = (input) =>
    this.liveOwnerOrNull(input.sessionId)?.captureMessageSteeringInputs?.(input) ?? {
      kind: 'codex-unavailable'
    }
  helperBackgroundCommand: Adapter['helperBackgroundCommand'] = (sessionId) =>
    this.liveOwnerOrNull(sessionId)?.helperBackgroundCommand?.(sessionId)

  projectOptions: Adapter['projectOptions'] = (sessionId, options) =>
    this.liveOwnerOrNull(sessionId)?.projectOptions?.(sessionId, options)

  readOptions = async (input: { sessionId: string; fence: number }) => {
    const reader = this.owner(input.sessionId).readOptions
    if (!reader) {
      throw new Error(`structured session ${input.sessionId} does not report options`)
    }
    return reader(input)
  }

  generateText: NonNullable<Adapter['generateText']> = (input) => {
    const { adapter } = this.requireAgent(input)
    if (!adapter.generateText) {
      return Promise.reject(new Error(`${input.agent} cannot run an independent text task`))
    }
    return adapter.generateText(input)
  }

  copyConversation: NonNullable<Adapter['copyConversation']> = (input) => {
    const { adapter } = this.requireAgent(input.identity)
    if (!adapter.copyConversation) {
      return Promise.reject(new Error(`${input.identity.agent} cannot copy a conversation`))
    }
    return adapter.copyConversation(input)
  }

  prepareChatDelete: NonNullable<Adapter['prepareChatDelete']> = async (id, roots) =>
    this.liveOwnerOrNull(id)?.prepareChatDelete?.(id, roots)

  readOwnTitle = async (id: string) => (await this.liveOwnerOrNull(id)?.readOwnTitle?.(id)) ?? null

  closeSession: NonNullable<Adapter['closeSession']> = (...args) =>
    this.stopSession(args[0], (adapter) => adapter.closeSession?.(...args))

  forceCloseSession: NonNullable<Adapter['forceCloseSession']> = (...args) =>
    this.stopSession(args[0], (adapter) =>
      (adapter.forceCloseSession ?? adapter.closeSession)?.call(adapter, ...args)
    )

  disposeSession: NonNullable<Adapter['disposeSession']> = (...args) =>
    this.stopSession(args[0], (adapter) =>
      (adapter.disposeSession ?? adapter.closeSession)?.call(adapter, ...args)
    )

  private async stopSession(
    sessionId: string,
    stop: (adapter: Adapter) => Promise<boolean> | undefined
  ): Promise<boolean> {
    const route = this.routes.get(sessionId)
    if (!route) {
      // Missing routes prove no stop; claiming success would incorrectly release a durable lease.
      return false
    }
    if (route.state === 'acquiring') {
      return this.releaseAcquisition({ sessionId })
    }
    return stopSessionRoute(route, () => stop(route.registration.adapter))
  }

  hasOwnedAcquisition = (sessionId: string): boolean => {
    const route = this.routes.get(sessionId)
    return (
      ((route?.state === 'stopped' || route?.state === 'kill-delivered') && !!route.acquisition) ||
      route?.registration.adapter.hasOwnedAcquisition?.(sessionId) === true
    )
  }

  stoppedAcquisition = (sessionId: string) => {
    const route = this.routes.get(sessionId)
    return route?.state === 'stopped' || route?.state === 'kill-delivered'
      ? route.acquisition
      : undefined
  }

  async closeAll(): Promise<void> {
    if (this.allAdaptersClosed) {
      return
    }
    if (this.closePromise) {
      return this.closePromise
    }
    this.closePromise = (async () => {
      try {
        await this.closeAdapters()
        // Preserve per-session shutdown proof; an empty map cannot distinguish stopped from unseen sessions.
        for (const route of this.routes.values()) {
          route.state = 'stopped'
        }
        this.allAdaptersClosed = true
      } finally {
        this.closePromise = null
      }
    })()
    return this.closePromise
  }

  /** Retain stop receipts until durable ownership is released. */
  acknowledgeSessionRelease = (
    sessionId: string,
    acquisition?: StructuredAgentSessionAcquisitionReceipt
  ): void =>
    acknowledgeSessionRouteRelease(this.routes, this.stoppedAcquisition, sessionId, acquisition)

  private owner(sessionId: string): Adapter {
    const adapter = this.liveOwnerOrNull(sessionId)
    if (!adapter) {
      throw new Error(`no live structured adapter owns ${sessionId}`)
    }
    return adapter
  }

  private capabilityOwner(sessionId: string, agent?: string): StructuredAgentRegistration | null {
    const route = this.routes.get(sessionId)
    const live = route?.state === 'live' ? route.registration : null
    return live ?? (agent ? this.agents.registration(agent) : null)
  }

  private liveOwnerOrNull(sessionId: string): Adapter | null {
    const route = this.routes.get(sessionId)
    return route?.state === 'live' ? route.registration.adapter : null
  }

  private requireAgent(
    identity: Pick<AgentSessionJournalIdentity, 'agent'>
  ): StructuredAgentRegistration {
    const registration = this.agents.registration(identity.agent)
    if (!registration) {
      throw new Error(`structured sessions do not support ${identity.agent}`)
    }
    return registration
  }

  private adapters = (): Adapter[] => this.agents.registrations().map((r) => r.adapter)

  private allAdapters = (): Adapter[] => {
    const extra = this.extraAdapters?.()
    return extra?.length ? [...this.adapters(), ...extra] : this.adapters()
  }
}

// Owns the approval mode one live Muse session runs: what Muse reports, and what Orca sets.

import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '#shared/concurrency/abort-signal-reason'
import type { StructuredAgentSessionProviderOpenInput } from '../../native-chat/agent-session-wire/startup/structured-agent-session-provider-open-contract'
import type { MspConnection } from './msp-connection'
import {
  museApprovalModeForPermission,
  musePermissionForApprovalMode,
  type MuseMspResolvedLaunch
} from './msp-launch'
import { applyMuseMspApprovalMode, setMuseMspApprovalWireMode } from './msp-options'
import { parseMspApprovalMode, type MspApprovalMode } from './msp-protocol'

export type MuseApprovalTurnReadiness = 'ready' | 'settle' | 'apply' | 'acquire'

export class MuseMspSessionApprovalMode {
  private confirmedChoice: AgentChatPermissionChoice | undefined
  private confirmedWireMode: MspApprovalMode | undefined
  private observedWireMode: MspApprovalMode | undefined
  private requestedChoice: AgentChatPermissionChoice
  private readSavedMode: (() => AgentChatPermissionChoice | null) | undefined
  private overridden: boolean
  private failed: Error | null = null
  private latestSeq = 0
  private inFlightSeq: number | null = null
  private newestChange: Promise<void> = Promise.resolve()
  private readonly onReplaced = new Set<() => void>()

  constructor(
    private readonly connection: MspConnection,
    private readonly launch: MuseMspResolvedLaunch
  ) {
    this.confirmedChoice = launch.permissionMode
    this.confirmedWireMode = launch.approvalMode
    this.requestedChoice = launch.permissionMode
    this.overridden = launch.permissionMode !== 'own'
  }

  get current(): AgentChatPermissionChoice | undefined {
    return this.confirmedChoice
  }

  get desiredChoice(): AgentChatPermissionChoice {
    return this.readSavedMode?.() ?? this.requestedChoice
  }

  readSavedChoice(): AgentChatPermissionChoice | null {
    return this.readSavedMode?.() ?? null
  }

  get sequence(): number {
    return this.latestSeq
  }

  requiresAcquisition(mode: AgentChatPermissionChoice): boolean {
    if ((mode === 'ask') !== this.launch.disableApprovalJudge) {
      return true
    }
    if (this.failed !== null) {
      return true
    }
    if (mode === 'own') {
      return (
        this.launch.permissionMode !== 'own' || this.overridden || this.confirmedChoice !== 'own'
      )
    }
    return false
  }

  checkReadyForTurn(mode: AgentChatPermissionChoice): MuseApprovalTurnReadiness {
    if (this.requiresAcquisition(mode)) {
      return 'acquire'
    }
    if (this.inFlightSeq !== null) {
      return 'settle'
    }
    if (!this.matchesConfirmed(mode)) {
      return 'apply'
    }
    return 'ready'
  }

  observe(mode: string | undefined): void {
    const parsed = parseMspApprovalMode(mode)
    this.observedWireMode = parsed
    if (this.inFlightSeq !== null || this.failed !== null) {
      return
    }
    if (!parsed) {
      this.confirmedWireMode = undefined
      if (this.confirmedChoice !== 'own') {
        this.confirmedChoice = undefined
      }
      return
    }
    this.confirmedWireMode = parsed
    if (
      this.confirmedChoice === 'own' &&
      !this.overridden &&
      this.launch.permissionMode === 'own'
    ) {
      return
    }
    if (this.confirmedChoice && museApprovalModeForPermission(this.confirmedChoice) === parsed) {
      return
    }
    this.confirmedChoice = musePermissionForApprovalMode(parsed, this.launch.disableApprovalJudge)
  }

  apply(sessionId: string, mode: AgentChatPermissionChoice, signal?: AbortSignal): Promise<void> {
    this.requestedChoice = mode
    if (this.requiresAcquisition(mode)) {
      // Never send an incompatible mode to this process or clear an earlier unrecovered refusal.
      this.latestSeq += 1
      this.inFlightSeq = null
      this.newestChange = Promise.resolve()
      this.wakeWaiters()
      return Promise.resolve()
    }
    if (mode === 'own') {
      return Promise.resolve()
    }
    return this.sendWireChange(sessionId, mode, signal)
  }

  /** Rejects when the newest change was refused or unanswered, so Muse may run a wider mode. */
  async settled(signal?: AbortSignal): Promise<void> {
    for (;;) {
      throwIfSignalAborted(signal)
      const awaited = this.newestChange
      let wake: (() => void) | undefined
      const replaced = new Promise<{ kind: 'replaced' }>((resolve) => {
        wake = () => resolve({ kind: 'replaced' })
        this.onReplaced.add(wake)
      })
      const outcome = await (async () => {
        try {
          return await waitForPromiseWithSignal(
            Promise.race([
              awaited.then(
                () => ({ kind: 'ok' as const }),
                (error: unknown) => ({ kind: 'err' as const, error })
              ),
              replaced
            ]),
            signal
          )
        } finally {
          if (wake) {
            this.onReplaced.delete(wake)
          }
        }
      })()
      if (awaited !== this.newestChange || outcome.kind === 'replaced') {
        continue
      }
      if (outcome.kind === 'err') {
        throw outcome.error
      }
      if (this.failed !== null) {
        throw this.failed
      }
      return
    }
  }

  /** `reported`: the exact mode Muse runs now; undefined when it named none Orca knows. */
  async applyAtStart(
    sessionId: string,
    reported: MspApprovalMode | undefined,
    options: Pick<StructuredAgentSessionProviderOpenInput, 'permissionMode' | 'signal'>
  ): Promise<void> {
    this.readSavedMode = options.permissionMode
    const initialWireMode = this.observedWireMode ?? reported
    let inEffect = initialWireMode
    const readDesired = () =>
      // A judge-off process only runs Ask; the host replaces it before delivery for any other pick.
      this.launch.disableApprovalJudge
        ? 'ask'
        : (options.permissionMode?.() ?? this.launch.permissionMode)

    for (let attempt = 0; attempt < 8; attempt += 1) {
      throwIfSignalAborted(options.signal)
      const mode = readDesired()
      const wireMode = museApprovalModeForPermission(mode)
      if (!wireMode) {
        if ((this.observedWireMode ?? inEffect) !== initialWireMode) {
          if (!initialWireMode) {
            throw new Error('Muse approval mode changed before switching to own settings')
          }
          const restoreSeq = ++this.latestSeq
          this.inFlightSeq = restoreSeq
          this.confirmedChoice = undefined
          this.confirmedWireMode = undefined
          try {
            await setMuseMspApprovalWireMode({
              connection: this.connection,
              sessionId,
              wireMode: initialWireMode,
              signal: options.signal
            })
          } catch (error) {
            if (this.latestSeq === restoreSeq) {
              this.inFlightSeq = null
              this.failed = error instanceof Error ? error : new Error(String(error))
            }
            throw error
          }
          if (this.latestSeq !== restoreSeq) {
            inEffect = this.observedWireMode
            continue
          }
          this.inFlightSeq = null
          this.observedWireMode = initialWireMode
          this.confirmedWireMode = initialWireMode
          inEffect = initialWireMode
          continue
        }
        if (this.inFlightSeq !== null || this.failed !== null) {
          throw this.failed ?? new Error('Muse approval mode did not settle during startup')
        }
        this.confirmedWireMode = initialWireMode
        this.confirmedChoice = mode
        this.requestedChoice = mode
        this.overridden = this.launch.permissionMode !== 'own'
        return
      }
      if (wireMode === inEffect && (this.observedWireMode ?? inEffect) === wireMode) {
        if (this.inFlightSeq !== null || this.failed !== null) {
          throw this.failed ?? new Error('Muse approval mode did not settle during startup')
        }
        this.confirmedWireMode = wireMode
        this.confirmedChoice = mode
        this.requestedChoice = mode
        this.overridden = true
        return
      }
      const applied = this.sendWireChange(sessionId, mode, options.signal)
      await applied
      if (this.newestChange !== applied) {
        inEffect = this.observedWireMode
        continue
      }
      inEffect = wireMode
    }
    if (this.inFlightSeq !== null || this.failed !== null) {
      throw this.failed ?? new Error('Muse approval mode did not settle during startup')
    }
    const finalMode = readDesired()
    const finalWireMode = museApprovalModeForPermission(finalMode)
    const settledWireMode = this.observedWireMode ?? inEffect
    if (finalWireMode ? settledWireMode !== finalWireMode : settledWireMode !== initialWireMode) {
      throw new Error(
        `Muse approval mode did not settle to ${finalWireMode ?? 'own'} during startup`
      )
    }
    this.confirmedWireMode = settledWireMode
    this.confirmedChoice = finalMode
    this.requestedChoice = finalMode
    this.overridden = finalMode !== 'own' || this.launch.permissionMode !== 'own'
  }

  private matchesConfirmed(mode: AgentChatPermissionChoice): boolean {
    if (this.failed !== null || this.inFlightSeq !== null) {
      return false
    }
    if ((mode === 'ask') !== this.launch.disableApprovalJudge) {
      return false
    }
    if (mode === 'own') {
      return (
        this.launch.permissionMode === 'own' && !this.overridden && this.confirmedChoice === 'own'
      )
    }
    const expectedWireMode = museApprovalModeForPermission(mode)
    return (
      expectedWireMode !== undefined &&
      this.confirmedChoice === mode &&
      this.confirmedWireMode === expectedWireMode
    )
  }

  private sendWireChange(
    sessionId: string,
    mode: AgentChatPermissionChoice,
    signal?: AbortSignal
  ): Promise<void> {
    const seq = ++this.latestSeq
    this.inFlightSeq = seq
    this.overridden = true
    this.confirmedChoice = undefined
    this.confirmedWireMode = undefined
    const change = applyMuseMspApprovalMode({
      connection: this.connection,
      sessionId,
      mode,
      signal
    }).then(
      (wireMode) => {
        if (this.latestSeq === seq) {
          this.inFlightSeq = null
          if (wireMode) {
            this.observedWireMode = wireMode
            this.confirmedWireMode = wireMode
            this.confirmedChoice = mode
          }
        }
      },
      (error: unknown) => {
        if (this.latestSeq === seq) {
          this.inFlightSeq = null
          this.confirmedChoice = undefined
          this.confirmedWireMode = undefined
          this.failed = error instanceof Error ? error : new Error(String(error))
        }
        throw error
      }
    )
    this.newestChange = change
    void change.catch(() => undefined)
    this.wakeWaiters()
    return change
  }

  private wakeWaiters(): void {
    for (const wake of this.onReplaced) {
      wake()
    }
  }
}

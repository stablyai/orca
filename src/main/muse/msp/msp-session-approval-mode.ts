import { StructuredAgentSessionInputNotAdmitted } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import { refuseLiveInput } from '../../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-input'
// Owns the approval mode one live Muse session runs: what Muse reports, and what Orca sets.

import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import {
  isAbortSignalReason,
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

type MuseApprovalTurnReadiness = 'ready' | 'settle' | 'apply' | 'acquire'

export class MuseMspSessionApprovalMode {
  private confirmedChoice: AgentChatPermissionChoice | undefined
  private confirmedWireMode: MspApprovalMode | undefined
  private observedWireMode: MspApprovalMode | undefined
  private requestedChoice: AgentChatPermissionChoice
  private readSavedMode: (() => AgentChatPermissionChoice | null) | undefined
  private overridden: boolean
  private failed: Error | null = null
  private latestSeq = 0
  private activeWireOps = 0
  private wireChain: Promise<void> = Promise.resolve()
  private readonly onStateChanged = new Set<() => void>()

  constructor(
    private readonly connection: MspConnection,
    private readonly launch: MuseMspResolvedLaunch
  ) {
    // Nothing is confirmed until Muse reports or confirms a mode on the wire.
    this.confirmedChoice = undefined
    this.confirmedWireMode = undefined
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
    if (this.activeWireOps > 0) {
      return 'settle'
    }
    if (!this.matchesConfirmed(mode)) {
      return 'apply'
    }
    return 'ready'
  }

  guardTurn(mode: AgentChatPermissionChoice, checkTarget: () => void) {
    const sequence = this.sequence
    const check = () => {
      checkTarget()
      return this.checkReadyForTurn(mode)
    }
    // An unsolicited observation can change the confirmed mode without a local write.
    return { readiness: check(), canWrite: () => check() === 'ready' && this.sequence === sequence }
  }

  observe(mode: string | undefined): void {
    const parsed = parseMspApprovalMode(mode)
    this.observedWireMode = parsed
    if (this.activeWireOps > 0 || this.failed !== null) {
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
      this.notifyWaiters()
      return Promise.resolve()
    }
    if (mode === 'own') {
      return Promise.resolve()
    }
    return this.sendWireChange(sessionId, mode, signal)
  }

  /** Waits until every queued wire change has settled; rejects if the newest change failed. */
  async settled(signal?: AbortSignal): Promise<void> {
    return this.awaitWireDrain(signal, true)
  }

  private async awaitWireDrain(
    signal: AbortSignal | undefined,
    exitOnAcquire: boolean
  ): Promise<void> {
    for (;;) {
      throwIfSignalAborted(signal)
      if (this.failed !== null) {
        throw this.failed
      }
      if (exitOnAcquire && this.requiresAcquisition(this.desiredChoice)) {
        return
      }
      if (this.activeWireOps === 0) {
        return
      }
      const awaited = this.wireChain
      let wake: (() => void) | undefined
      const changed = new Promise<void>((resolve) => {
        wake = resolve
        this.onStateChanged.add(wake)
      })
      try {
        await waitForPromiseWithSignal(Promise.race([awaited, changed]), signal)
      } finally {
        if (wake) {
          this.onStateChanged.delete(wake)
        }
      }
    }
  }

  /** `reported`: the exact mode Muse reported in session/start or session/resume; undefined if omitted. */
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
          const restoreSeq = this.latestSeq + 1
          await this.sendWireRestore(sessionId, initialWireMode, options.signal)
          if (this.latestSeq !== restoreSeq) {
            inEffect = this.observedWireMode
            continue
          }
          inEffect = initialWireMode
          continue
        }
        if (this.activeWireOps > 0) {
          await this.awaitWireDrain(options.signal, false)
          inEffect = this.observedWireMode
          continue
        }
        if (this.failed !== null) {
          throw this.failed
        }
        this.overridden = this.launch.permissionMode !== 'own'
        this.confirmedWireMode = initialWireMode
        this.confirmedChoice = this.overridden
          ? musePermissionForApprovalMode(initialWireMode, this.launch.disableApprovalJudge)
          : 'own'
        this.requestedChoice = mode
        return
      }
      if (inEffect !== undefined && wireMode === inEffect && this.observedWireMode === wireMode) {
        if (this.activeWireOps > 0) {
          await this.awaitWireDrain(options.signal, false)
          inEffect = this.observedWireMode
          continue
        }
        if (this.failed !== null) {
          throw this.failed
        }
        this.confirmedWireMode = wireMode
        this.confirmedChoice = mode
        this.requestedChoice = mode
        this.overridden = true
        return
      }
      const changeSeq = this.latestSeq + 1
      await this.sendWireChange(sessionId, mode, options.signal)
      if (this.latestSeq !== changeSeq) {
        inEffect = this.observedWireMode
        continue
      }
      inEffect = wireMode
    }
    if (this.activeWireOps > 0) {
      await this.awaitWireDrain(options.signal, false)
    }
    if (this.failed !== null) {
      throw this.failed
    }
    const finalMode = readDesired()
    const finalWireMode = museApprovalModeForPermission(finalMode)
    const settledWireMode = this.observedWireMode ?? inEffect
    if (finalWireMode ? settledWireMode !== finalWireMode : settledWireMode !== initialWireMode) {
      throw new Error(
        `Muse approval mode did not settle to ${finalWireMode ?? 'own'} during startup`
      )
    }
    this.overridden = finalMode !== 'own' || this.launch.permissionMode !== 'own'
    this.confirmedWireMode = settledWireMode
    this.confirmedChoice =
      finalMode === 'own' && this.overridden
        ? musePermissionForApprovalMode(settledWireMode, this.launch.disableApprovalJudge)
        : finalMode
    this.requestedChoice = finalMode
  }

  private matchesConfirmed(mode: AgentChatPermissionChoice): boolean {
    if (this.failed !== null || this.activeWireOps > 0) {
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
    this.overridden = true
    return this.enqueueWireOp(
      seq,
      async () => {
        throwIfSignalAborted(signal)
        const wireMode = await applyMuseMspApprovalMode({
          connection: this.connection,
          sessionId,
          mode,
          signal
        })
        if (wireMode) {
          this.observedWireMode = wireMode
          if (this.latestSeq === seq) {
            this.confirmedWireMode = wireMode
            this.confirmedChoice = mode
          }
        }
      },
      signal
    )
  }

  private sendWireRestore(
    sessionId: string,
    wireMode: MspApprovalMode,
    signal?: AbortSignal
  ): Promise<void> {
    const seq = ++this.latestSeq
    return this.enqueueWireOp(
      seq,
      async () => {
        throwIfSignalAborted(signal)
        await setMuseMspApprovalWireMode({
          connection: this.connection,
          sessionId,
          wireMode,
          signal
        })
        this.observedWireMode = wireMode
        if (this.latestSeq === seq) {
          this.confirmedWireMode = wireMode
        }
      },
      signal
    )
  }

  private enqueueWireOp(
    seq: number,
    run: () => Promise<void>,
    signal?: AbortSignal
  ): Promise<void> {
    this.activeWireOps += 1
    this.confirmedChoice = undefined
    this.confirmedWireMode = undefined
    const op = this.wireChain.then(async () => {
      try {
        if (this.failed !== null) {
          throw this.failed
        }
        if (this.latestSeq !== seq) {
          return
        }
        await run()
      } catch (error: unknown) {
        if (this.latestSeq === seq || !isAbortSignalReason(signal, error)) {
          this.confirmedChoice = undefined
          this.confirmedWireMode = undefined
          this.failed ??= error instanceof Error ? error : new Error(String(error))
        }
        throw error
      } finally {
        this.activeWireOps -= 1
        this.notifyWaiters()
      }
    })
    this.wireChain = op.catch(() => undefined)
    void op.catch(() => undefined)
    this.notifyWaiters()
    return op
  }

  private notifyWaiters(): void {
    for (const wake of this.onStateChanged) {
      wake()
    }
  }
}

export async function awaitApprovalSettledOrReplace(
  approval: MuseMspSessionApprovalMode,
  signal: AbortSignal | undefined,
  liveSteer: boolean
): Promise<void> {
  try {
    await approval.settled(signal)
  } catch (error) {
    if (isAbortSignalReason(signal, error)) {
      throw error
    }
    if (liveSteer) {
      refuseLiveInput()
    }
    // Muse may still run a wider mode, so a fresh process takes this message.
    throw new StructuredAgentSessionInputNotAdmitted(undefined, 'replaced')
  }
}

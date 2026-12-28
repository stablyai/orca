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

export class MuseMspSessionApprovalMode {
  current: AgentChatPermissionChoice
  private observedWireMode: MspApprovalMode | undefined
  private newestChange: Promise<void> = Promise.resolve()
  private readonly onReplaced = new Set<() => void>()

  constructor(
    private readonly connection: MspConnection,
    private readonly launch: MuseMspResolvedLaunch
  ) {
    this.current = launch.permissionMode
  }

  observe(mode: string | undefined): void {
    const parsed = parseMspApprovalMode(mode)
    this.observedWireMode = parsed
    if (
      this.current === 'own' ||
      (parsed && museApprovalModeForPermission(this.current) === parsed)
    ) {
      return
    }
    this.current =
      musePermissionForApprovalMode(parsed, this.launch.disableApprovalJudge) ?? this.current
  }

  apply(sessionId: string, mode: AgentChatPermissionChoice, signal?: AbortSignal): Promise<void> {
    const { connection } = this
    const change = applyMuseMspApprovalMode({ connection, sessionId, mode, signal }).then(
      (wireMode) => {
        if (this.newestChange === change) {
          if (wireMode) {
            this.observedWireMode = wireMode
          }
          this.current = mode
        }
      }
    )
    this.newestChange = change
    void change.catch(() => undefined)
    for (const wake of this.onReplaced) {
      wake()
    }
    return change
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
      return
    }
  }

  /** `reported`: the exact mode Muse runs now; undefined when it named none Orca knows. */
  async applyAtStart(
    sessionId: string,
    reported: MspApprovalMode | undefined,
    options: Pick<StructuredAgentSessionProviderOpenInput, 'permissionMode' | 'signal'>
  ): Promise<void> {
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
          await setMuseMspApprovalWireMode({
            connection: this.connection,
            sessionId,
            wireMode: initialWireMode,
            signal: options.signal
          })
          this.observedWireMode = initialWireMode
          inEffect = initialWireMode
          continue
        }
        this.current = mode
        return
      }
      if (wireMode === inEffect && (this.observedWireMode ?? inEffect) === wireMode) {
        this.current = mode
        return
      }
      const applied = this.apply(sessionId, mode, options.signal)
      await applied
      if (this.newestChange !== applied) {
        inEffect = this.observedWireMode
        continue
      }
      inEffect = wireMode
    }
    const finalMode = readDesired()
    const finalWireMode = museApprovalModeForPermission(finalMode)
    const settledWireMode = this.observedWireMode ?? inEffect
    if (finalWireMode ? settledWireMode !== finalWireMode : settledWireMode !== initialWireMode) {
      throw new Error(
        `Muse approval mode did not settle to ${finalWireMode ?? 'own'} during startup`
      )
    }
    if (!finalWireMode || museApprovalModeForPermission(this.current) === finalWireMode) {
      this.current = finalMode
    }
  }
}

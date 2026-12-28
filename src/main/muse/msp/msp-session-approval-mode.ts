// Owns the approval mode one live Muse session runs: what Muse reports, and what Orca sets.

import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type { StructuredAgentSessionProviderOpenInput } from '../../native-chat/agent-session-wire/startup/structured-agent-session-provider-open-contract'
import type { MspConnection } from './msp-connection'
import {
  museApprovalModeForPermission,
  musePermissionForApprovalMode,
  type MuseMspResolvedLaunch
} from './msp-launch'
import { applyMuseMspApprovalMode } from './msp-options'
import type { MspApprovalMode } from './msp-protocol'

export class MuseMspSessionApprovalMode {
  current: AgentChatPermissionChoice
  /** Rejects while the newest change is refused or unanswered, so Muse may run a wider mode. */
  settled: Promise<void> = Promise.resolve()

  constructor(
    private readonly connection: MspConnection,
    private readonly launch: MuseMspResolvedLaunch
  ) {
    this.current = launch.permissionMode
  }

  observe(mode: string | undefined): void {
    this.current =
      musePermissionForApprovalMode(mode, this.launch.disableApprovalJudge) ?? this.current
  }

  apply(sessionId: string, mode: AgentChatPermissionChoice, signal?: AbortSignal): Promise<void> {
    const { connection } = this
    const change = applyMuseMspApprovalMode({ connection, sessionId, mode, signal }).then(() => {
      this.current = mode
    })
    this.settled = change
    void change.catch(() => undefined)
    return change
  }

  /** `reported`: the exact mode Muse runs now; undefined when it named none Orca knows. */
  async applyAtStart(
    sessionId: string,
    reported: MspApprovalMode | undefined,
    options: Pick<StructuredAgentSessionProviderOpenInput, 'permissionMode' | 'signal'>
  ): Promise<void> {
    let inEffect = reported
    for (;;) {
      // A judge-off process only runs Ask; the host replaces it before delivery for any other pick.
      const mode = this.launch.disableApprovalJudge
        ? 'ask'
        : (options.permissionMode?.() ?? this.launch.permissionMode)
      const wireMode = museApprovalModeForPermission(mode)
      if (!wireMode || (wireMode === inEffect && this.current === mode)) {
        return
      }
      await this.apply(sessionId, mode, options.signal)
      inEffect = wireMode
    }
  }
}

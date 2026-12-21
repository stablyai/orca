import { OrcaRuntimeWithStructuredSessionCliWriterHost } from './structured-session-cli-writer-host'
import * as workerAccount from '../../orchestration/terminal-authority/structured-sessions/worker-session-account-pin'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { structuredChatWorkspaceTrustDecision } from '../../../agent-launch/trust/agent-workspace-trust-spawn'

export abstract class OrcaRuntimeWithWorkerAccountHome extends OrcaRuntimeWithStructuredSessionCliWriterHost {
  protected readPinnedWorkerAccountHome(
    record: AgentSessionRecord
  ): ReturnType<typeof workerAccount.workerSessionPinnedAccountHome> {
    return workerAccount.workerSessionPinnedAccountHome(
      record,
      this.getOrchestrationDbIfAvailable(),
      this.requireStore().getSettings()
    )
  }

  protected async preparePinnedWorkerAccountHome(
    record: AgentSessionRecord,
    directory: string
  ): Promise<ReturnType<typeof workerAccount.workerSessionPinnedAccountHome>> {
    const pinned = this.readPinnedWorkerAccountHome(record)
    if (pinned) {
      await workerAccount.preparePinnedWorkerWorkspaceTrust(record.provider, pinned.path, {
        workspacePath: directory,
        launchEnv: this.structuredAgentLaunchEnv(
          record.provider,
          this.requireStore().getSettings()
        ),
        wslDistro: null,
        settings: this.requireStore().getSettings(),
        repoDecision: structuredChatWorkspaceTrustDecision(record.location, this.requireStore())
      })
    }
    return pinned
  }
}

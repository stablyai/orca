import * as workerAccount from '../../orchestration/terminal-authority/structured-sessions/worker-session-account-pin'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { structuredChatWorkspaceTrustDecision } from '../../../agent-launch/trust/agent-workspace-trust-spawn'
import type { StructuredAgentAccountHomesHost } from './structured-session-account-home'

type PinnedAccountHome = ReturnType<typeof workerAccount.workerSessionPinnedAccountHome>

/** The account home a worker chat was started on with `--account`. */
export class StructuredWorkerAccountHome {
  constructor(
    private readonly host: Pick<
      StructuredAgentAccountHomesHost,
      'getOrchestrationDb' | 'requireStore' | 'launchEnv'
    >
  ) {}

  read(record: AgentSessionRecord): PinnedAccountHome {
    return workerAccount.workerSessionPinnedAccountHome(
      record,
      this.host.getOrchestrationDb(),
      this.host.requireStore().getSettings()
    )
  }

  async prepare(record: AgentSessionRecord, directory: string): Promise<PinnedAccountHome> {
    const pinned = this.read(record)
    if (pinned) {
      const store = this.host.requireStore()
      await workerAccount.preparePinnedWorkerWorkspaceTrust(record.provider, pinned.path, {
        workspacePath: directory,
        launchEnv: this.host.launchEnv(record.provider, store.getSettings()),
        wslDistro: null,
        settings: store.getSettings(),
        repoDecision: structuredChatWorkspaceTrustDecision(record.location, store)
      })
    }
    return pinned
  }
}

import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import type {
  AgentPromptActivity,
  AgentPromptWaitTextCache
} from './agent-prompt-submission-verification'
import { resolveAuthoritativeWaitPermission } from '../wait/terminal-wait-detection'
import { getDisplayPromptLifecycle } from '../../workspaces/process-listing/runtime-worktree-status-projection'
import type { selectFreshExplicitAgentStatus } from '../../workspaces/process-listing/runtime-hook-agent-row-selection'
import type { TerminalWaitPermissionInputs } from '../wait/interactive-wait-evidence'
import { readAgentPromptWaitText } from './agent-prompt-submission-verification'
import type { AgentPromptLifecycles } from './agent-prompt-lifecycles'
import type { TitleDisplayClear } from '../../workspaces/process-listing/runtime-worktree-status-projection'

export type AgentPromptActivitiesHost = {
  /** Throws once the handle names another terminal. */
  assertHandleTargetsPty(handle: string, ptyId: string): void
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  getOutputSequence(ptyId: string): number
  getLifecycleGeneration(ptyId: string): number
  getFreshStatus(handle: string, ptyId: string): ReturnType<typeof selectFreshExplicitAgentStatus>
  getTitleDisplayClear(ptyId: string): TitleDisplayClear | null
  readInputs(handle: string, ptyId: string, waitText?: string): TerminalWaitPermissionInputs
  readWaitText(handle: string, ptyId: string): string
}

/** What an agent is doing now, in the terms a prompt write compares before and after its Enter. */
export class AgentPromptActivities {
  constructor(
    private readonly host: AgentPromptActivitiesHost,
    private readonly lifecycles: AgentPromptLifecycles
  ) {}

  read(
    handle: string,
    ptyId: string,
    waitTextCache?: AgentPromptWaitTextCache
  ): AgentPromptActivity {
    this.host.assertHandleTargetsPty(handle, ptyId)
    const outputSequence = this.host.getOutputSequence(ptyId)
    const explicit = this.host.getFreshStatus(handle, ptyId)
    const explicitFloor = this.lifecycles.explicitStatusFloor(ptyId)
    const nativeLifecycle = this.lifecycles.get(ptyId)
    // Compare against main's projected baseline, which held a stale-working clear.
    const lifecycle = getDisplayPromptLifecycle(
      nativeLifecycle,
      this.host.getTitleDisplayClear(ptyId)
    )
    const ptyStatus =
      lifecycle || explicitFloor === undefined
        ? (this.host.getPty(ptyId)?.lastAgentStatus ?? null)
        : null
    const lifecycleIsNewer =
      lifecycle &&
      (!explicit ||
        lifecycle.updatedAt > explicit.updatedAt ||
        (lifecycle.updatedAt === explicit.updatedAt && lifecycle.status === 'permission'))
    const waitText = waitTextCache
      ? readAgentPromptWaitText(waitTextCache, outputSequence, () =>
          this.host.readWaitText(handle, ptyId)
        )
      : undefined
    const waitInputs = this.host.readInputs(handle, ptyId, waitText)
    const status = lifecycleIsNewer ? lifecycle.status : (explicit?.status ?? ptyStatus ?? null)
    const screenPermission =
      resolveAuthoritativeWaitPermission(waitInputs.terminal, explicit, waitInputs.lifecycle) !==
      null
    const permissionSource =
      status === 'permission'
        ? lifecycleIsNewer || !explicit
          ? 'title'
          : 'hook'
        : screenPermission
          ? 'screen'
          : undefined
    return {
      generation: this.host.getLifecycleGeneration(ptyId),
      permissionSequence: this.lifecycles.permissionSequence(ptyId),
      workingSequence: nativeLifecycle?.workingSequence ?? 0,
      // A prompt starts the main agent's turn; child work can hold the row working across it.
      explicitWorkingStartedAt:
        explicit?.status === 'working' ? explicit.mainAgentWorkingStartedAt : null,
      explicitRestedAt: explicit?.mainAgentRestedAt ?? null,
      outputSequence,
      permissionSource,
      status: screenPermission ? 'permission' : status
    }
  }
}

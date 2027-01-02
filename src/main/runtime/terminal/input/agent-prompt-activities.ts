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

type AgentPromptActivitiesHost = {
  /** Throws once the handle names another terminal. */
  assertHandleTargetsPty(handle: string, ptyId: string): void
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  getOutputSequence(ptyId: string): number
  getLifecycleGeneration(ptyId: string): number
  getFreshStatus(handle: string, ptyId: string): ReturnType<typeof selectFreshExplicitAgentStatus>
  getTitleDisplayClear(ptyId: string): TitleDisplayClear | null
  readInputs(handle: string, ptyId: string, waitText?: string): TerminalWaitPermissionInputs
  readWaitText(handle: string, ptyId: string): string
  /** True when the pane's only permission wait is an Antigravity OSC report over a non-dialog composer. */
  suppressesAntigravityOscPermission?(handle: string, ptyId: string): boolean
  /** True while an Antigravity pane has no caught-up screen to judge such a report by. */
  lacksAntigravityScreen?(ptyId: string): boolean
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
    const suppressOscPermission =
      this.host.suppressesAntigravityOscPermission?.(handle, ptyId) === true
    const effectiveExplicit =
      suppressOscPermission && explicit?.status === 'permission' ? null : explicit
    const effectiveLifecycle =
      suppressOscPermission && lifecycle?.status === 'permission' ? null : lifecycle
    const effectivePtyStatus =
      suppressOscPermission && ptyStatus === 'permission' ? null : ptyStatus
    const lifecycleIsNewer =
      effectiveLifecycle &&
      (!effectiveExplicit ||
        effectiveLifecycle.updatedAt > effectiveExplicit.updatedAt ||
        (effectiveLifecycle.updatedAt === effectiveExplicit.updatedAt &&
          effectiveLifecycle.status === 'permission'))
    const waitText = waitTextCache
      ? readAgentPromptWaitText(waitTextCache, outputSequence, () =>
          this.host.readWaitText(handle, ptyId)
        )
      : undefined
    const waitInputs = this.host.readInputs(handle, ptyId, waitText)
    const status = lifecycleIsNewer
      ? effectiveLifecycle.status
      : (effectiveExplicit?.status ?? effectivePtyStatus ?? null)
    const screenPermission =
      resolveAuthoritativeWaitPermission(
        waitInputs.terminal,
        effectiveExplicit,
        waitInputs.lifecycle
      ) !== null
    const permissionSource =
      status === 'permission'
        ? lifecycleIsNewer || !effectiveExplicit
          ? 'title'
          : 'hook'
        : screenPermission
          ? 'screen'
          : undefined
    if (suppressOscPermission) {
      this.lifecycles.discountReportedPermissions(ptyId)
    } else if (status !== 'permission' || this.host.lacksAntigravityScreen?.(ptyId) !== true) {
      // Without a screen the live status blocks, and the count waits for the catch-up.
      this.lifecycles.countReportedPermissions(ptyId)
    }
    return {
      generation: this.host.getLifecycleGeneration(ptyId),
      permissionSequence: this.lifecycles.permissionSequence(ptyId),
      workingSequence: nativeLifecycle?.workingSequence ?? 0,
      // A prompt starts the main agent's turn; child work can hold the row working across it.
      explicitWorkingStartedAt:
        effectiveExplicit?.status === 'working'
          ? effectiveExplicit.mainAgentWorkingStartedAt
          : null,
      explicitRestedAt: effectiveExplicit?.mainAgentRestedAt ?? null,
      outputSequence,
      permissionSource,
      status: screenPermission ? 'permission' : status
    }
  }
}

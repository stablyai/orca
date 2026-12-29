import type { OrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import type { ProjectExecutionRuntimeResolution } from '#shared/execution-host/project-execution-runtime'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import { stoppedDistroRefusal } from '../../../../../../agent-session/records/agent-triggered-start-refusal'
import { sessionCallerOf } from '../../../../../../orchestration/addressing/orchestration-caller-identity'
import { OrchestrationError } from '../../../../../../orchestration/orchestration-error'
import { resolveLocalWorkspaceRuntime } from '../../../../../../../workspaces/execution-host/local-project-runtime-resolution'
import { getWorktreeCreationLayout } from '../../../../../../../workspaces/paths/worktree-logic'
import { blockedWslDistroForPath } from '../../../../../../../wsl/filesystem/wsl-path-blocked-distro'
import { refuseChatInStoppedDistro } from '../../../chat-assignee-admission'
import { resolveExistingWorkerWorkspace } from '../placement/folder-worktree-placement'
import type { LocalWorkerStartRequest } from '../worker-start-input'

type WorkerCaller = Pick<
  LocalWorkerStartRequest,
  'runtime' | 'callerSession' | 'helperCreator' | 'coordinator'
>

/** Before anything is created or probed: an agent's worker must not boot a stopped distro. */
export async function refuseAgentWorkerInStoppedDistro(
  caller: WorkerCaller,
  target: {
    chat: OrcaSessionId | null
    existingWorktree: string
    /** Set when the start creates its worktree. */
    creationRepo?: () => Promise<string>
  }
): Promise<void> {
  if (process.platform !== 'win32' || !(await isKnownAgent(caller))) {
    return
  }
  if (target.chat) {
    return refuseChatInStoppedDistro(target.chat)
  }
  const places = await workerPlaces(caller.runtime, target).catch(() => {
    // A target that does not resolve is refused, in its own words, by the start itself.
    return []
  })
  for (const { path, wslDistro } of places) {
    const refusal = await stoppedDistroRefusal('This worker would run in', () =>
      blockedWslDistroForPath(path, wslDistro)
    )
    if (refusal) {
      throw new OrchestrationError('wsl_distro_stopped', `${refusal} No effects were applied.`, {
        effectsApplied: false
      })
    }
  }
}

/** False when Orca can't tell: a person at a terminal may start the distro. */
async function isKnownAgent(caller: WorkerCaller): Promise<boolean> {
  if (sessionCallerOf(caller.callerSession) || caller.helperCreator) {
    return true
  }
  const { records, agents } = caller.runtime.parts
  const { paneKey, terminalHandle } = caller.coordinator ?? {}
  // A restart gives the pane a new handle; its shell keeps the old one.
  const handle = (paneKey && records.getTerminalHandleForPaneKey(paneKey)) || terminalHandle
  return !!handle && (await agents.isTerminalRunningAgent(handle))
}

/** Every folder the start touches, with the distro its programs run in. */
async function workerPlaces(
  runtime: OrcaRuntimeService,
  target: { existingWorktree: string; creationRepo?: () => Promise<string> }
): Promise<{ path: string; wslDistro: string | undefined }[]> {
  if (!target.creationRepo) {
    const worktree = await resolveExistingWorkerWorkspace(
      runtime,
      undefined,
      target.existingWorktree
    )
    return worktree
      ? [
          {
            path: worktree.path,
            wslDistro: distroOf(runtime.parts.catalog.resolveProjectRuntimeForWorktree(worktree.id))
          }
        ]
      : []
  }
  const store = runtime.parts.host.requireStore()
  const repo = await runtime.showRepo(await target.creationRepo())
  const wslDistro = distroOf(resolveLocalWorkspaceRuntime(store, repo, repo.path))
  return [
    { path: repo.path, wslDistro },
    { path: getWorktreeCreationLayout(repo, store.getSettings()).path, wslDistro }
  ]
}

function distroOf(resolution: ProjectExecutionRuntimeResolution | undefined): string | undefined {
  return resolution?.status === 'resolved' && resolution.runtime.kind === 'wsl'
    ? resolution.runtime.distro
    : undefined
}

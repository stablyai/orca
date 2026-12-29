import type { OrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import type { ProjectExecutionRuntimeResolution } from '#shared/execution-host/project-execution-runtime'
import { errorMessage } from '#shared/errors/error-message'
import { parseWslDistroHold } from '#shared/remote-runtime/wsl-hosts/wsl-distro-stopped-hold'
import type { OrcaRuntimeService } from '../../../../../../orca-runtime'
import type { BackgroundStartHold } from '../../../../../../agent-session/records/agent-session-background-start-hold'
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

type WorkerPlacement = {
  existingWorktree: string
  /** Set when the start creates its worktree. */
  creationRepo?: () => Promise<string>
}

/** Before anything is created or probed: an agent's worker must not boot a stopped distro. */
export async function refuseAgentWorkerInStoppedDistro(
  caller: WorkerCaller,
  target: WorkerPlacement & { chat: OrcaSessionId | null }
): Promise<void> {
  if (process.platform !== 'win32' || !(await isKnownAgent(caller))) {
    return
  }
  if (target.chat) {
    return refuseChatInStoppedDistro(target.chat)
  }
  const refusal = await stoppedDistroRefusal('This worker would run in', () =>
    workerStartHold(caller.runtime, target)
  )
  if (refusal) {
    throw new OrchestrationError('wsl_distro_stopped', `${refusal} No effects were applied.`, {
      effectsApplied: false
    })
  }
}

async function workerStartHold(
  runtime: OrcaRuntimeService,
  target: WorkerPlacement
): Promise<BackgroundStartHold | null> {
  let places: Awaited<ReturnType<typeof workerPlaces>>
  try {
    places = await workerPlaces(runtime, target)
  } catch (error) {
    // A folder workspace holds as it resolves. Any other failure the start reports itself.
    return parseWslDistroHold(errorMessage(error))
  }
  for (const { path, wslDistro } of places) {
    const blocked = await blockedWslDistroForPath(path, wslDistro)
    if (blocked) {
      return blocked
    }
  }
  return null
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
  target: WorkerPlacement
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

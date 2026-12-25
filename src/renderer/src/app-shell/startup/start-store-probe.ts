// Debug branch only: logs the window's open files and texts whenever they change after start. Never merge.
import { useAppStore } from '../../store/index'
import type { WorkspaceSessionHostRead } from '../../lib/workspace/persistence/workspace-session-host-hydration'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'

function sendStartProbe(value: unknown): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: debug channel the main handler intercepts.
  void window.api.session.get(`probe:${JSON.stringify(value)}` as ExecutionHostId).catch(() => {})
}

export function startStoreProbe(): void {
  let last = ''
  const log = (): void => {
    const state = useAppStore.getState()
    const value = {
      open: state.openFiles.map((file) => [
        file.filePath.slice(-14),
        file.worktreeId.slice(-14),
        file.runtimeEnvironmentId?.slice(0, 8) ?? null,
        state.editorDrafts[file.id]?.slice(-14) ?? null
      ]),
      repos: state.repos.map((repo) => [repo.path.slice(-10), repo.executionHostId ?? null])
    }
    const text = JSON.stringify(value)
    if (text !== last) {
      last = text
      sendStartProbe({ step: 'store', ...value })
    }
  }
  log()
  // oxlint-disable-next-line app-store-performance/no-whole-hot-map-selector -- debug branch: any change counts.
  const stop = useAppStore.subscribe(log)
  setTimeout(stop, 60_000)
}

export function sendReadProbe(
  read: WorkspaceSessionHostRead,
  sshHostByServer: ReadonlyMap<ExecutionHostId, ExecutionHostId>
): void {
  sendStartProbe({
    step: 'read',
    sshHostByServer: [...sshHostByServer],
    repos: useAppStore
      .getState()
      .repos.map((repo) => [repo.path.slice(-10), repo.executionHostId ?? null]),
    hydratedServers: read.hydratedRuntimeSessionHostIds,
    hostByKey: read.contestedPrimaryHostBySessionKey,
    parked: Object.keys(read.contestedHostWorkspaceSessions),
    files: Object.values(read.session.openFilesByWorktree ?? {})
      .flat()
      .map((file) => [
        file.filePath.slice(-14),
        file.dirtyDraftContent?.slice(-14) ?? null,
        file.runtimeEnvironmentId?.slice(0, 8) ?? null
      ])
  })
}

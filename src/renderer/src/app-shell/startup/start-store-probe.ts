// Debug branch only: logs the window's open files and texts whenever they change after start. Never merge.
import { useAppStore } from '../../store/index'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'

export function sendStartProbe(value: unknown): void {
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
      stranded: Object.values(state.strandedEditorDrafts)
        .flat()
        .map((file) => [file.filePath.slice(-14), file.dirtyDraftContent?.slice(-14) ?? null]),
      repos: state.repos.map((repo) => [repo.path.slice(-10), repo.executionHostId ?? null])
    }
    const text = JSON.stringify(value)
    if (text !== last) {
      last = text
      sendStartProbe({ step: 'store', ...value })
    }
  }
  log()
  const stop = useAppStore.subscribe(log)
  setTimeout(stop, 60_000)
}

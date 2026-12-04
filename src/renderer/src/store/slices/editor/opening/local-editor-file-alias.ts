import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { getConnectionIdForFileFromState } from '@/lib/workspace/ownership/connection-owner-resolution'
import { userNamedFileAccess } from '@/lib/files/access/local-file-access'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import type { AppState } from '../../../types'
import { runtimeOwnerKey } from '../file-ids/editor-file-ids'
import type { OpenFileOptions } from '../types/editor-files-slice'
import type { OpenFile } from '../types/open-file'

type FileToOpen = Omit<OpenFile, 'id' | 'isDirty'>

export function isLocalEditorFile(state: AppState, file: FileToOpen): boolean {
  const route = file.operationProvenance?.generation.route
  return (
    file.mode === 'edit' &&
    !file.externalSshTargetId &&
    !file.terminalArtifactGrantId &&
    runtimeOwnerKey(file.runtimeEnvironmentId) === null &&
    (!route?.executionHostId || route.executionHostId === LOCAL_EXECUTION_HOST_ID) &&
    getConnectionIdForFileFromState(state, file.worktreeId, file.filePath) === null
  )
}

export function editorFileAliasCandidates(
  state: AppState,
  file: FileToOpen,
  options: OpenFileOptions | undefined
): OpenFile[] | undefined {
  const runtimeEnvironmentId = file.operationProvenance
    ? file.operationProvenance.generation.route.runtimeEnvironmentId
    : file.runtimeEnvironmentId !== undefined
      ? file.runtimeEnvironmentId
      : options?.suppressActiveRuntimeFallback
        ? null
        : state.settings?.activeRuntimeEnvironmentId
  if (
    file.mode !== 'edit' ||
    isPairedWebClientWindow() ||
    getRendererAppPlatform() !== 'darwin' ||
    (options?.executionHostId && options.executionHostId !== LOCAL_EXECUTION_HOST_ID) ||
    runtimeOwnerKey(runtimeEnvironmentId) !== null
  ) {
    return
  }
  const key = file.filePath.normalize('NFC')
  const candidates: OpenFile[] = []
  for (const open of state.openFiles) {
    if (open.worktreeId !== file.worktreeId || open.mode !== 'edit') {
      continue
    }
    if (open.filePath === file.filePath && runtimeOwnerKey(open.runtimeEnvironmentId) === null) {
      return
    }
    if (open.filePath.normalize('NFC') === key && isLocalEditorFile(state, open)) {
      candidates.push(open)
    }
  }
  return candidates.length > 0 && isLocalEditorFile(state, file) ? candidates : undefined
}

const pendingIdentities = new Map<string, Promise<string | undefined>>()

function readFileIdentity(file: FileToOpen): Promise<string | undefined> {
  const userNamed =
    file.worktreeId === FLOATING_TERMINAL_WORKTREE_ID || file.filePath === file.relativePath
  const key = `${userNamed}:${file.filePath}`
  const pending = pendingIdentities.get(key)
  if (pending) {
    return pending
  }
  const read = requestFileIdentity(file.filePath, userNamed).finally(() => {
    pendingIdentities.delete(key)
  })
  pendingIdentities.set(key, read)
  return read
}

async function requestFileIdentity(
  filePath: string,
  userNamed: boolean
): Promise<string | undefined> {
  try {
    const { fileIdentity } = await window.api.fs.stat({
      filePath,
      includeFileIdentity: true,
      ...(userNamed ? { access: userNamedFileAccess() } : {})
    })
    return fileIdentity
  } catch {
    return undefined
  }
}

export async function findEditorFileAlias(
  file: FileToOpen,
  candidates: readonly OpenFile[]
): Promise<OpenFile | undefined> {
  // A normalized name only narrows the search. Files on the same volume can still have distinct ids.
  const identity = await readFileIdentity(file)
  if (identity === undefined) {
    return
  }
  for (const candidate of candidates) {
    if ((await readFileIdentity(candidate)) === identity) {
      return candidate
    }
  }
}

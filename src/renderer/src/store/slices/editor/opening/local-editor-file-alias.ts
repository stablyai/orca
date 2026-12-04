import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { getConnectionIdForFileFromState } from '@/lib/workspace/ownership/connection-owner-resolution'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import type { AppState } from '../../../types'
import { runtimeOwnerKey } from '../file-ids/editor-file-ids'
import type { OpenFileOptions } from '../types/editor-files-slice'
import type { OpenFile } from '../types/open-file'

type FileToOpen = Omit<OpenFile, 'id' | 'isDirty'>
export type EditorFileAliasIndex = Map<string, Map<string, OpenFile[]>>

const aliasesByOpenFiles = new WeakMap<OpenFile[], EditorFileAliasIndex>()
const normalizedPaths = new WeakMap<OpenFile, string>()

export function usesLocalMacFileIdentity(): boolean {
  return !isPairedWebClientWindow() && getRendererAppPlatform() === 'darwin'
}

export function indexEditorFileAlias(index: EditorFileAliasIndex, file: OpenFile): void {
  if (
    file.mode !== 'edit' ||
    runtimeOwnerKey(file.runtimeEnvironmentId) !== null ||
    file.externalSshTargetId
  ) {
    return
  }
  let path = normalizedPaths.get(file)
  if (path === undefined) {
    path = file.filePath.normalize('NFC')
    normalizedPaths.set(file, path)
  }
  let workspace = index.get(file.worktreeId)
  if (!workspace) {
    workspace = new Map()
    index.set(file.worktreeId, workspace)
  }
  const files = workspace.get(path)
  if (files) {
    files.push(file)
  } else {
    workspace.set(path, [file])
  }
}

export function rememberEditorFileAliases(
  openFiles: OpenFile[],
  index: EditorFileAliasIndex
): void {
  aliasesByOpenFiles.set(openFiles, index)
}

export function carryEditorFileAliases(previous: OpenFile[], openFiles: OpenFile[]): void {
  const index = aliasesByOpenFiles.get(previous)
  if (index) {
    rememberEditorFileAliases(openFiles, index)
  }
}

export function isLocalEditorFile(state: AppState, file: FileToOpen): boolean {
  const route = file.operationProvenance?.generation.route
  return (
    file.mode === 'edit' &&
    !file.externalSshTargetId &&
    !file.terminalArtifactGrantId &&
    runtimeOwnerKey(file.runtimeEnvironmentId) === null &&
    runtimeOwnerKey(route?.runtimeEnvironmentId) === null &&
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
    !usesLocalMacFileIdentity() ||
    (options?.executionHostId && options.executionHostId !== LOCAL_EXECUTION_HOST_ID) ||
    runtimeOwnerKey(runtimeEnvironmentId) !== null
  ) {
    return
  }
  const bucket = aliasesByOpenFiles
    .get(state.openFiles)
    ?.get(file.worktreeId)
    ?.get(file.filePath.normalize('NFC'))
  if (
    !bucket ||
    bucket.some((open) => open.filePath === file.filePath) ||
    !isLocalEditorFile(state, file)
  ) {
    return
  }
  const candidates = bucket.filter((open) => isLocalEditorFile(state, open))
  return candidates.length > 0 ? candidates : undefined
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
      ...(userNamed ? { access: { kind: 'user-file' as const } } : {})
    })
    return fileIdentity
  } catch {
    return undefined
  }
}

export async function findEditorFileAlias(
  file: FileToOpen,
  candidates: readonly OpenFile[],
  isCurrent: () => boolean,
  isStillOpen: (file: OpenFile) => boolean
): Promise<OpenFile | undefined> {
  // A normalized name only narrows the search. Files on the same volume can still have distinct ids.
  if (!isCurrent()) {
    return undefined
  }
  const identity = await readFileIdentity(file)
  if (identity === undefined) {
    return undefined
  }
  for (const candidate of candidates) {
    if (!isCurrent()) {
      return undefined
    }
    if (isStillOpen(candidate) && (await readFileIdentity(candidate)) === identity) {
      return candidate
    }
  }
  return undefined
}

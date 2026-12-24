import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { getRendererAppPlatform } from '@/app-shell/platform/renderer-app-platform'
import { getConnectionIdForFileFromState } from '@/lib/workspace/ownership/connection-owner-resolution'
import { getRuntimeTargetForFileOwner } from '@/lib/files/access/file-owner-runtime-target'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../../../shared/workspace/identity/floating-workspace-id'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'
import type { AppState } from '../../../types'
import { runtimeOwnerKey } from '../file-ids/editor-file-ids'
import type { OpenFileOptions } from '../types/editor-files-slice'
import type { OpenFile } from '../types/open-file'

type FileToOpen = Omit<OpenFile, 'id' | 'isDirty'>
export type EditorFileAliasIndex = Map<string, Map<string, OpenFile[]>>

const aliasesByOpenFiles = new WeakMap<OpenFile[], EditorFileAliasIndex>()
const aliasKeys = new WeakMap<OpenFile, string>()

// Why case too: APFS is case-insensitive by default, so Readme.md and README.md (Git keeps the old
// case after a case-only rename) reach one file.
// Lowering first sends ẞ via ß to ss: APFS opens Straße.md, STRAẞE.md and STRASSE.md as one file.
function aliasKey(filePath: string): string {
  return filePath.normalize('NFC').toLowerCase().toUpperCase().toLowerCase().normalize('NFC')
}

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
  let key = aliasKeys.get(file)
  if (key === undefined) {
    key = aliasKey(file.filePath)
    aliasKeys.set(file, key)
  }
  let workspace = index.get(file.worktreeId)
  if (!workspace) {
    workspace = new Map()
    index.set(file.worktreeId, workspace)
  }
  const files = workspace.get(key)
  if (files) {
    files.push(file)
  } else {
    workspace.set(key, [file])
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

function canReadLocalIdentity(state: AppState, file: FileToOpen) {
  return (
    isLocalEditorFile(state, file) &&
    getRuntimeTargetForFileOwner(state, file.worktreeId, file.runtimeEnvironmentId)?.kind ===
      'local'
  )
}

export function editorFileAliasCandidates(
  state: AppState,
  file: FileToOpen,
  options: OpenFileOptions | undefined
): OpenFile[] | undefined {
  const resolveAliases = options?.resolveFileAliases && !isPairedWebClientWindow()
  if (
    file.mode !== 'edit' ||
    (!resolveAliases && !usesLocalMacFileIdentity()) ||
    (options?.executionHostId && options.executionHostId !== LOCAL_EXECUTION_HOST_ID) ||
    runtimeOwnerKey(file.operationProvenance?.generation.route.runtimeEnvironmentId) !== null
  ) {
    return
  }
  const bucket = resolveAliases
    ? state.openFiles.filter(
        (open) =>
          open.worktreeId === file.worktreeId &&
          open.mode === 'edit' &&
          (open.filePath === file.filePath || open.loadedFileIdentity !== undefined)
      )
    : aliasesByOpenFiles.get(state.openFiles)?.get(file.worktreeId)?.get(aliasKey(file.filePath))
  if (
    !bucket?.length ||
    bucket.some((open) => open.filePath === file.filePath && isLocalEditorFile(state, open)) ||
    !canReadLocalIdentity(state, file)
  ) {
    return
  }
  const candidates = bucket.filter((open) => isLocalEditorFile(state, open))
  return candidates.length > 0 ? candidates : undefined
}

// Keep optional file probes well inside the host's ten-second editor request deadline.
const PLUGIN_ALIAS_BUDGET_MS = 1000

const pendingIdentities = new Map<string, Promise<string | undefined>>()

function readFileIdentity(file: FileToOpen, deadline?: number): Promise<string | undefined> {
  const userNamed =
    file.worktreeId === FLOATING_TERMINAL_WORKTREE_ID || file.filePath === file.relativePath
  if (deadline !== undefined) {
    const remaining = deadline - performance.now()
    return remaining > 0
      ? withTimeout(requestFileIdentity(file.filePath, userNamed), remaining, undefined)
      : Promise.resolve(undefined)
  }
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

export async function verifyLocalEditorFile(
  get: () => AppState,
  file: FileToOpen,
  expectedIdentity: string
): Promise<boolean> {
  if (isPairedWebClientWindow() || !canReadLocalIdentity(get(), file)) {
    return false
  }
  const identity = await readFileIdentity(file, performance.now() + PLUGIN_ALIAS_BUDGET_MS)
  return identity === expectedIdentity && canReadLocalIdentity(get(), file)
}

export async function findEditorFileAlias(
  file: FileToOpen,
  candidates: readonly OpenFile[],
  isCurrent: () => boolean,
  isStillOpen: (file: OpenFile) => boolean,
  requireLoadedIdentity = false
): Promise<OpenFile | undefined> {
  // A normalized name only narrows the search. Files on the same volume can still have distinct ids.
  if (!isCurrent()) {
    return undefined
  }
  const deadline = requireLoadedIdentity ? performance.now() + PLUGIN_ALIAS_BUDGET_MS : undefined
  const identity = await readFileIdentity(file, deadline)
  if (identity === undefined) {
    return undefined
  }
  for (const candidate of candidates) {
    if (!isCurrent()) {
      return undefined
    }
    if (requireLoadedIdentity && candidate.loadedFileIdentity !== identity) {
      continue
    }
    if (isStillOpen(candidate) && (await readFileIdentity(candidate, deadline)) === identity) {
      return candidate
    }
  }
  return undefined
}

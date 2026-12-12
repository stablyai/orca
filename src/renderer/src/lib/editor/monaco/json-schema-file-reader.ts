import { URI } from 'monaco-editor/esm/vs/base/common/uri.js'
import { useAppStore } from '@/store'
import { toEditorModelUri } from '@/components/editor/model-lifetime/identity/editor-model-uri'
import { getEditorModelOwnerKey } from '@/components/editor/model-lifetime/identity/editor-model-owner'
import { getEditorFileOperationContext } from '@/lib/editor/file-operations/editor-file-operation-owner'
import { readWorktreeFileContent } from '@/runtime/files/reads/runtime-file-read-client'
import {
  isCaseInsensitiveRuntimeRoot,
  isWindowsAbsolutePathLike,
  normalizeRuntimePathSeparators,
  relativePathInsideRoot,
  resolveRuntimePath
} from '../../../../../shared/file-access/cross-platform-path'

function deriveWorkspaceRoot(filePath: string, relativePath: string): string | null {
  const normFile = normalizeRuntimePathSeparators(filePath)
  const normRel = normalizeRuntimePathSeparators(relativePath).replace(/^\/+/, '')
  if (!normRel) {
    return null
  }
  const suffix = `/${normRel}`
  const foldCase = isCaseInsensitiveRuntimeRoot(filePath)
  const haystack = foldCase ? normFile.toLowerCase() : normFile
  const needle = foldCase ? suffix.toLowerCase() : suffix
  if (!haystack.endsWith(needle)) {
    return null
  }
  const sliced = normFile.slice(0, normFile.length - suffix.length)
  if (!sliced) {
    return null
  }
  // Preserve trailing slash on Windows drive-root workspaces (`C:` -> `C:/`) so path guards recognize Windows semantics.
  return /^[a-z]:$/i.test(sliced) ? `${sliced}/` : sliced
}

function toRequestedHostPath(requested: URI, root: string): string {
  if (requested.scheme.toLowerCase() === 'file') {
    return requested.fsPath
  }
  if (!isWindowsAbsolutePathLike(root)) {
    return requested.path
  }
  return requested.authority.toLowerCase().endsWith('-unc')
    ? `/${requested.path}`
    : normalizeRuntimePathSeparators(requested.path.replace(/^\/(?=[a-z]:[\\/]|\\\\)/i, ''))
}

export async function readJsonSchemaFile(uri: string): Promise<string> {
  const requested = URI.parse(uri)
  const requestedScheme = requested.scheme.toLowerCase()
  if (requestedScheme !== 'file' && requestedScheme !== 'vscode-remote') {
    throw new Error('Unsupported JSON schema URI')
  }
  const requestedAuthority = requested.authority.toLowerCase()
  const state = useAppStore.getState()
  let matchesRemoteFilePath = false
  let lastOwnerError: unknown

  for (const file of state.openFiles) {
    if (!file.worktreeId) {
      continue
    }
    const ownerKey = getEditorModelOwnerKey(file, state)
    const root = deriveWorkspaceRoot(file.filePath, file.relativePath)
    if (!root) {
      continue
    }
    const model = URI.parse(toEditorModelUri(file.filePath, ownerKey))
    if (
      model.scheme.toLowerCase() !== requestedScheme ||
      model.authority.toLowerCase() !== requestedAuthority
    ) {
      if (requestedScheme === 'file' && ownerKey) {
        const resolved = resolveRuntimePath(root, requested.fsPath)
        if (relativePathInsideRoot(root, resolved) !== null) {
          matchesRemoteFilePath = true
        }
      }
      continue
    }
    const requestedPath = toRequestedHostPath(requested, root)
    // Resolve `..` first so a prefix match cannot escape the owning workspace root.
    const filePath = resolveRuntimePath(root, requestedPath)
    if (relativePathInsideRoot(root, filePath) === null) {
      continue
    }
    let context: ReturnType<typeof getEditorFileOperationContext>
    try {
      context = getEditorFileOperationContext(state, file, root)
    } catch (error) {
      lastOwnerError = error
      continue
    }
    const result = await readWorktreeFileContent(context, filePath)
    if (result.isBinary) {
      throw new Error('JSON schema is not a text file')
    }
    return result.content
  }

  if (lastOwnerError) {
    throw lastOwnerError
  }
  if (matchesRemoteFilePath) {
    // An absolute file: reference drops the remote authority; require a relative reference instead.
    throw new Error('Use a relative workspace schema reference for remote files')
  }
  throw new Error('JSON schema is outside the owning open workspace')
}

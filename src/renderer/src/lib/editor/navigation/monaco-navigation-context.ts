import type * as Monaco from 'monaco-editor'
import { useAppStore } from '@/store/index'
import { findWorktreeById } from '@/store/github/refresh/worktree-refresh'
import { findIndexedFolderWorkspaceOwner } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { runtimeEnvironmentIdOrLocalUnlessTwin } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { buildWorkspaceFileContextForFile } from '@/runtime/files/workspace-file-host-routing'
import { searchRuntimeFiles } from '@/runtime/files/search/runtime-file-search-client'
import { readWorktreeFileContent } from '@/runtime/files/reads/runtime-file-read-client'
import { readRuntimeDirectory } from '@/runtime/files/reads/runtime-directory-read'
import { runtimePathsExist } from '@/runtime/files/metadata/runtime-path-existence-batch'
import type { DefinitionSearchHost } from './symbol-definition-resolver'
import type { ResolvedEditorNavContext } from './monaco-navigation-providers'
import { MAX_PARSE_BYTES } from './tree-sitter-runtime'
import { isWindowsAbsolutePathLike } from '../../../../../shared/file-access/cross-platform-path'

export type NavigationModelContext = {
  worktreeId: string
  filePath: string
  relativePath: string
  mode?: 'edit' | 'diff'
  diffSide?: 'original' | 'modified'
}

export type PendingCrossFileTarget = {
  filePath: string
  relativePath: string
  worktreeId: string
  runtimeEnvironmentId: string | null
  line: number
  column: number
  matchLength: number
  /** The definition's line as parsed; absent for references. */
  lineContent?: string
}

const modelContextStacks = new Map<string, NavigationModelContext[]>()
const pendingCrossFileTargets = new Map<string, PendingCrossFileTarget>()
const MAX_PENDING_TARGETS = 128
const MAX_READ_CACHE_ENTRIES = 40

export function getNavigationModelContext(modelUri: string): NavigationModelContext | null {
  return modelContextStacks.get(modelUri)?.at(-1) ?? null
}

/** Registers model context in a LIFO stack so overlapping Edit/Diff mounts restore cleanly on dispose. */
export function registerNavigationModelContext(
  modelUri: string,
  context: NavigationModelContext
): () => void {
  const stack = modelContextStacks.get(modelUri)
  if (stack) {
    stack.push(context)
  } else {
    modelContextStacks.set(modelUri, [context])
  }

  let disposed = false
  return () => {
    if (disposed) {
      return
    }
    disposed = true
    const current = modelContextStacks.get(modelUri)
    if (!current) {
      return
    }
    const idx = current.lastIndexOf(context)
    if (idx !== -1) {
      current.splice(idx, 1)
    }
    if (current.length === 0) {
      modelContextStacks.delete(modelUri)
    }
  }
}

/** Builds a host- and worktree-scoped URI safe for POSIX, Windows, and remote-host paths. */
export function buildNavigationTargetUri(
  monaco: typeof Monaco,
  filePath: string,
  worktreePath: string,
  worktreeId: string,
  runtimeEnvironmentId: string | null
): Monaco.Uri {
  const normalizedPath = isWindowsAbsolutePathLike(worktreePath)
    ? filePath.replace(/\\/g, '/')
    : filePath
  const leadingPath = normalizedPath.startsWith('/') ? normalizedPath : `/${normalizedPath}`
  const scopeQuery = `wt=${encodeURIComponent(worktreeId)}&env=${encodeURIComponent(runtimeEnvironmentId ?? 'local')}`
  return monaco.Uri.from({
    scheme: 'orca-nav',
    path: leadingPath,
    query: scopeQuery
  })
}

export function rememberCrossFileTarget(
  uriKey: string,
  target: PendingCrossFileTarget,
  options?: { keepExisting?: boolean }
): void {
  const existing = options?.keepExisting ? pendingCrossFileTargets.get(uriKey) : undefined
  if (existing) {
    // Newer locations may reuse the line number after the file changed, so its text no longer applies.
    existing.lineContent = undefined
    return
  }
  pendingCrossFileTargets.delete(uriKey)
  if (pendingCrossFileTargets.size >= MAX_PENDING_TARGETS) {
    const oldest = pendingCrossFileTargets.keys().next().value
    if (oldest !== undefined) {
      pendingCrossFileTargets.delete(oldest)
    }
  }
  pendingCrossFileTargets.set(uriKey, target)
}

export function getPendingCrossFileTarget(uriKey: string): PendingCrossFileTarget | undefined {
  return pendingCrossFileTargets.get(uriKey)
}

function resolveWorktreeRoot(
  worktreeId: string,
  filePath: string,
  relativePath: string
): string | null {
  const state = useAppStore.getState()
  const worktree = findWorktreeById(state, worktreeId)
  if (worktree?.path) {
    return worktree.path
  }
  const folderWorkspace = findIndexedFolderWorkspaceOwner(selectFolderWorkspaces(state), worktreeId)
  if (folderWorkspace?.folderPath) {
    return folderWorkspace.folderPath
  }
  // Fallback: derive root when filePath ends with relativePath (preserve trailing slash on `C:\`).
  const normFile = filePath.replace(/\\/g, '/')
  const normRel = relativePath.replace(/\\/g, '/').replace(/^\/+/, '')
  if (normRel && normFile.endsWith(`/${normRel}`)) {
    const root = filePath.slice(0, filePath.length - normRel.length - 1)
    return /^[a-zA-Z]:$/.test(root) ? `${root}\\` : root
  }
  return null
}

/** True only for confirmed filesystem absence, never generic "not found", permission, or transport errors. */
export function isConfirmedMissingFileError(error: unknown): boolean {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = error.code
    if (typeof code === 'string' && code.length > 0) {
      return code === 'ENOENT' || code === 'ENOTDIR' || code === 'EISDIR'
    }
  }
  const raw = error instanceof Error ? error.message : String(error)
  const message = raw
    .trim()
    .replace(/^(?:Error invoking remote method '[^']+':\s*)?(?:Error:\s*)?/, '')
  return message === 'Not a regular file' || /^(?:ENOENT|ENOTDIR|EISDIR)(?::|\s|$)/.test(message)
}

export function resolveModelNavContext(
  model: Monaco.editor.ITextModel
): ResolvedEditorNavContext | null {
  const context = getNavigationModelContext(model.uri.toString())
  if (!context || !context.worktreeId) {
    return null
  }
  const { worktreeId, filePath, relativePath } = context
  const worktreePath = resolveWorktreeRoot(worktreeId, filePath, relativePath)
  if (!worktreePath) {
    return null
  }
  const state = useAppStore.getState()
  const runtimeEnvironmentId = runtimeEnvironmentIdOrLocalUnlessTwin(state, worktreeId) ?? null
  const fileContext = buildWorkspaceFileContextForFile(
    worktreeId,
    worktreePath,
    filePath,
    runtimeEnvironmentId
  )
  const readCache = new Map<string, string>()
  const host: DefinitionSearchHost = {
    searchFiles: (options, signal) => searchRuntimeFiles(fileContext, options, signal),
    readFile: async (targetPath) => {
      let result: Awaited<ReturnType<typeof readWorktreeFileContent>>
      try {
        result = await readWorktreeFileContent(fileContext, targetPath)
      } catch (error) {
        if (isConfirmedMissingFileError(error)) {
          return null
        }
        throw error
      }
      if (!result.isBinary && result.content.length <= MAX_PARSE_BYTES) {
        if (readCache.size >= MAX_READ_CACHE_ENTRIES) {
          const oldest = readCache.keys().next().value
          if (oldest !== undefined) {
            readCache.delete(oldest)
          }
        }
        readCache.set(targetPath, result.content)
      }
      return { content: result.content, isBinary: result.isBinary }
    },
    pathsExist: async (paths, options) => {
      const rows = await runtimePathsExist(fileContext, paths, undefined, options)
      if (options?.codedAbsenceOnly && rows.some((row) => 'error' in row)) {
        return []
      }
      return rows.map((row) => 'exists' in row && row.exists === true)
    },
    probePathsExist: async (paths) => {
      const rows = await runtimePathsExist(fileContext, paths, undefined, {
        codedAbsenceOnly: true
      })
      if (rows.length > 0 && rows.every((row) => 'error' in row && row.error === 'unverifiable')) {
        const fallbackRows = await runtimePathsExist(fileContext, paths)
        return fallbackRows.map((row) => ('exists' in row && row.exists === true ? true : null))
      }
      return rows.map((row) => ('exists' in row ? row.exists === true : null))
    },
    listDir: async (dirPath) => {
      const entries = await readRuntimeDirectory(fileContext, dirPath)
      return entries.map((entry) => ({ name: entry.name, isDirectory: entry.isDirectory }))
    }
  }
  return {
    worktreeId,
    worktreePath,
    filePath,
    relativePath,
    runtimeEnvironmentId,
    host,
    readCache
  }
}

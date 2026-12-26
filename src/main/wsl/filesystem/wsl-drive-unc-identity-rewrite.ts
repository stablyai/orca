/**
 * The re-key of a project whose folders get other paths: every identity string that names one of
 * them becomes the path the map gives (rekey-path-map.ts), as when a UNC Windows-drive project
 * (`\\wsl.localhost\<d>\mnt\c\x`) converts to its drive path (`C:\x`). Worktree ids, owner keys,
 * PTY session ids and editor file ids are rebuilt by the export's composite rewriters; user text
 * is never touched.
 */
import { isDeepStrictEqual } from 'node:util'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  PTY_SESSION_ID_SEPARATOR,
  WORKTREE_ID_SEPARATOR
} from '../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import { parseWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { MARKDOWN_PREVIEW_ID_PREFIX } from '../../../shared/workspace-layout/editor-tabs/markdown-preview-file-id'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import {
  parseEditorFileId,
  WSL_MOVE_FREE_TEXT_KEYS
} from '../../persistence/moving-wsl-projects/manifest-scope/wsl-move-canonical-form'
import { rewriteOrcadMigrationPathValue } from '../../persistence/migrating-orcad-catalog/path-rewrite/orcad-migration-path-rewrite'
import type { RekeyPathMap } from './rekey-path-map'

export type WslDriveUncRewriteScope = {
  repoIds: ReadonlySet<string>
  folderWorkspaceIds: ReadonlySet<string>
  paths: RekeyPathMap
}

export type WslDriveUncRewriter = {
  /** A path, file URL, worktree id, owner key, host-qualified key, PTY session id or editor id. */
  identity: (value: string) => string
  /** The start folder of a tab of `worktreeId`, which may be a Linux path. */
  startFolder?: (worktreeId: string, folder: string) => string
}

/** Kept as written: the ids a worktree used to have, so stragglers naming them still resolve. */
const VERBATIM_KEYS: ReadonlySet<string> = new Set(['priorWorktreeIds'])

export function createWslDriveUncRewriter(scope: WslDriveUncRewriteScope): WslDriveUncRewriter {
  const { paths } = scope
  const ownerInScope = (owner: string): boolean => {
    const key = parseWorkspaceKey(owner)
    if (key?.type === 'folder') {
      return scope.folderWorkspaceIds.has(key.folderWorkspaceId)
    }
    const id = key?.type === 'worktree' ? key.worktreeId : owner
    return (
      scope.folderWorkspaceIds.has(id) ||
      (id.includes(WORKTREE_ID_SEPARATOR) && scope.repoIds.has(getRepoIdFromWorktreeId(id)))
    )
  }
  const identity = (value: string): string => {
    const bar = value.indexOf('|')
    if (bar > 0 && parseExecutionHostId(value.slice(0, bar))) {
      // Another host's copy of a workspace keeps its id there.
      return value.slice(0, bar) === LOCAL_EXECUTION_HOST_ID
        ? `${value.slice(0, bar + 1)}${identity(value.slice(bar + 1))}`
        : value
    }
    if (value.startsWith(MARKDOWN_PREVIEW_ID_PREFIX)) {
      const documentId = value.slice(MARKDOWN_PREVIEW_ID_PREFIX.length)
      return `${MARKDOWN_PREVIEW_ID_PREFIX}${identity(documentId)}`
    }
    const editor = parseEditorFileId(value)
    if (editor) {
      return ownerInScope(editor[0])
        ? rewriteOrcadMigrationPathValue(value, 'editor-file-id', paths.owned)
        : value
    }
    const session = value.lastIndexOf(PTY_SESSION_ID_SEPARATOR)
    if (session > 0) {
      return ownerInScope(value.slice(0, session))
        ? rewriteOrcadMigrationPathValue(value, 'pty-session-id', paths.owned)
        : value
    }
    if (parseWorkspaceKey(value) || value.includes(WORKTREE_ID_SEPARATOR)) {
      return ownerInScope(value)
        ? rewriteOrcadMigrationPathValue(value, 'owner-key', paths.owned)
        : value
    }
    return paths.bare(value)
  }
  // Its id names no path, so it stays the same; at a drive path its terminals may be Windows ones.
  const isMovedFolderWorkspace = (id: string): boolean =>
    parseWorkspaceKey(id)?.type === 'folder' && ownerInScope(id)
  const { inDistro } = paths
  return inDistro
    ? {
        identity,
        startFolder: (worktreeId, folder) =>
          isMovedFolderWorkspace(worktreeId)
            ? inDistro(folder, 'drive')
            : identity(worktreeId) === worktreeId
              ? folder
              : inDistro(folder)
      }
    : { identity }
}

/** Two keys of one record that both carry data, and differ, after the re-key. */
export class WslDriveUncKeyCollisionError extends Error {
  constructor(readonly key: string) {
    super(`wsl_drive_unc_key_collision: ${key}`)
    this.name = 'WslDriveUncKeyCollisionError'
  }
}

/**
 * `value` with every identity string and record key passed through `rewriter`, skipping user text
 * and the verbatim keys; unchanged subtrees keep their reference. Two keys that become one merge
 * when either is empty or both match; otherwise throws WslDriveUncKeyCollisionError.
 */
export function rewriteWslDriveUncValue<T>(value: T, rewriter: WslDriveUncRewriter): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: rewriteNode maps strings to strings and rebuilds arrays and records in place, so the shape of T is kept.
  return rewriteNode(value, rewriter, false) as T
}

function rewriteNode(value: unknown, rewriter: WslDriveUncRewriter, skip: boolean): unknown {
  if (skip) {
    return value
  }
  if (typeof value === 'string') {
    return rewriter.identity(value)
  }
  if (Array.isArray(value)) {
    let changed = false
    const next = value.map((item) => {
      const mapped = rewriteNode(item, rewriter, false)
      changed ||= mapped !== item
      return mapped
    })
    return changed ? next : value
  }
  if (typeof value !== 'object' || value === null) {
    return value
  }
  let changed = false
  const entries = new Map<string, { child: unknown; rekeyed: boolean }>()
  for (const [key, child] of Object.entries(value)) {
    const verbatim = WSL_MOVE_FREE_TEXT_KEYS.has(key) || VERBATIM_KEYS.has(key)
    const nextKey = rewriter.identity(key)
    const nextChild = rewriteNode(
      key === 'startupCwd' ? withMovedStart(value, child, rewriter) : child,
      rewriter,
      verbatim
    )
    changed ||= nextKey !== key || nextChild !== child
    const rekeyed = nextKey !== key
    const other = entries.get(nextKey)
    entries.set(
      nextKey,
      other
        ? mergeWslDriveUncKeyedEntries(nextKey, other, { child: nextChild, rekeyed })
        : {
            child: nextChild,
            rekeyed
          }
    )
  }
  return changed
    ? Object.fromEntries([...entries].map(([key, entry]) => [key, entry.child]))
    : value
}

/** Left as it was, the tab would open in the old folder. */
function withMovedStart(tab: object, folder: unknown, rewriter: WslDriveUncRewriter): unknown {
  return rewriter.startFolder &&
    typeof folder === 'string' &&
    'worktreeId' in tab &&
    typeof tab.worktreeId === 'string'
    ? rewriter.startFolder(tab.worktreeId, folder)
    : folder
}

/** The re-keyed entry wins a tie: it is the one the user's UNC project wrote. */
export function mergeWslDriveUncKeyedEntries(
  key: string,
  a: { child: unknown; rekeyed: boolean },
  b: { child: unknown; rekeyed: boolean }
): { child: unknown; rekeyed: boolean } {
  const [converted, existing] = b.rekeyed && !a.rekeyed ? [b, a] : [a, b]
  if (isEmptyValue(existing.child) || isDeepStrictEqual(existing.child, converted.child)) {
    return converted
  }
  if (isEmptyValue(converted.child)) {
    return existing
  }
  throw new WslDriveUncKeyCollisionError(key)
}

function isEmptyValue(value: unknown): boolean {
  if (value === null || value === undefined) {
    return true
  }
  if (Array.isArray(value)) {
    return value.length === 0
  }
  return typeof value === 'object' && Object.keys(value).length === 0
}

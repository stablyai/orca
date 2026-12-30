import {
  parseExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { WorkspaceMetadataSet } from '../../../../../../shared/worktree/metadata/workspace-metadata-set'
import { getWorkspaceAttachments } from '../../../../../../shared/workspace-attachments/workspace-attachments'
import { getWorkspaceReferenceIdentity } from '../../../../../../shared/workspace-attachments/workspace-reference-identity'
import type { AppState } from '../../../types'
import { worktreeHostMatchOptions, worktreeMatchesHost } from './worktree-host-ownership'
import { selectWorktreesByRepo } from '../../../workspaces/catalog/workspace-record-fields'
import { replaceRecordEntries } from '@/store/record-transitions/keyed-record-transitions'

/** Where a record came from: this app's own main, or a paired host's runtime event stream. */
export type MetadataSetSource = { kind: 'local' } | { kind: 'environment'; environmentId: string }

// The row a record names, by its own execution host; a paired host's SSH twin is a different row.
function rowMatcher(
  state: AppState,
  set: WorkspaceMetadataSet,
  source: MetadataSetSource
): (row: Worktree) => boolean {
  if (source.kind === 'local') {
    const options = worktreeHostMatchOptions(state, set.repoId, set.hostId)
    return (row) => row.id === set.worktreeId && worktreeMatchesHost(row, set.hostId, options)
  }
  const environmentHost = toRuntimeExecutionHostId(source.environmentId)
  const options = worktreeHostMatchOptions(state, set.repoId, environmentHost)
  const sshHost = parseExecutionHostId(set.hostId)?.kind === 'ssh' ? set.hostId : null
  return (row) =>
    row.id === set.worktreeId &&
    worktreeMatchesHost(row, environmentHost, options) &&
    (sshHost ? row.hostId === sshHost : parseExecutionHostId(row.hostId ?? null)?.kind !== 'ssh')
}

// Fill pending names and missing issue titles without replacing local edits.
export function patchWorktreeMetadataSet(
  state: AppState,
  set: WorkspaceMetadataSet,
  source: MetadataSetSource
): { patch: Pick<AppState, 'worktreesByRepo'> | null; applied: boolean } {
  const titles = new Map<string, string>()
  for (const item of set.row.linkedItems ?? []) {
    const title = item.title?.trim()
    if (item.provider === 'github' && item.type === 'issue' && title) {
      titles.set(getWorkspaceReferenceIdentity(item), title)
    }
  }
  const rows = selectWorktreesByRepo(state)[set.repoId]
  const name = set.row.automaticName
  const index =
    (name || titles.size > 0) && rows ? rows.findIndex(rowMatcher(state, set, source)) : -1
  if (!rows || index === -1) {
    return { patch: null, applied: !name && titles.size === 0 }
  }
  const row = rows[index]
  if (name && row.instanceId !== name.instanceId) {
    return { patch: null, applied: true }
  }
  // A later title (a "-2" suffix) replaces only the automatic one still shown.
  const rename =
    name && (row.pendingFirstAgentMessageRename === true || row.displayName === name.replaces)
  const seen = new Set<string>()
  let filled = false
  const linkedItems =
    titles.size === 0
      ? row.linkedItems
      : getWorkspaceAttachments(row).map((item) => {
          const identity = getWorkspaceReferenceIdentity(item)
          const title = titles.get(identity)
          if (!title) {
            return item
          }
          seen.add(identity)
          if (item.title?.trim()) {
            return item
          }
          filled = true
          return { ...item, title }
        })
  // Every titled link must be listed here; one that isn't needs a listing that includes it.
  const applied = seen.size === titles.size
  if (!filled && !rename) {
    return { patch: null, applied }
  }
  const next = rows.slice()
  next[index] = {
    ...row,
    ...(filled ? { linkedItems } : {}),
    ...(rename
      ? {
          displayName: name.displayName,
          displayNameMode: 'fixed',
          pendingFirstAgentMessageRename: false,
          firstAgentMessageRenameError: null
        }
      : {})
  }
  return {
    patch: {
      worktreesByRepo: replaceRecordEntries(selectWorktreesByRepo(state), [[set.repoId, next]])
    },
    applied
  }
}

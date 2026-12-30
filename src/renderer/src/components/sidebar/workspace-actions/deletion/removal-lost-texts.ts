// @protected-copy
import type { AppState } from '@/store/types'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { listUnsavedFileNames } from '@/lib/editor/unsaved-files/unsaved-file-name-list'
import { textsOfRemovedWorkspaces } from '@/lib/workspace/persistence/stranded-editor-drafts'
import { captureWorkspaceChatDraftKeys } from '@/store/slices/worktrees/teardown/removed-worktree-chat-drafts'
import { countWorkspaceChatDrafts } from '@/store/slices/worktrees/teardown/workspace-chat-draft-count'
import type { WorktreePurgeTarget } from '@/store/slices/worktrees/teardown/purge/worktree-purge-target'
import { getRepoExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import type { RemovedTwinEntityIds } from '@/store/repos/removed-twin-entity-ids'

export type RemovedProject = { repoId: string; hostId: ExecutionHostId | null }

/** What a removal deletes besides the unsaved text of open files. */
export type RemovalLostTexts = {
  chatDrafts: number
  /** Terminals not open now whose saved text Orca still holds. */
  savedTerminals: number
  /** Files whose text Orca kept when their workspace went missing. */
  keptFiles: readonly string[]
}

type LostTextsState = Pick<
  AppState,
  | 'repos'
  | 'strandedEditorDrafts'
  | 'tabsByWorktree'
  | 'unifiedTabsByWorktree'
  | 'ptyIdsByTabId'
  | 'terminalLayoutsByTabId'
  | 'localOnlyScrollbackByTabId'
> &
  Partial<Pick<AppState, 'wslMovedProjects'>>

const hasEntries = (record: Readonly<Record<string, string>> | undefined): boolean =>
  Object.values(record ?? {}).some(Boolean)

/** A layout names the session holding its saved text, or holds that text itself. */
function hasSavedTerminalText(state: LostTextsState, tabId: string): boolean {
  const layout = state.terminalLayoutsByTabId[tabId]
  return (
    (state.ptyIdsByTabId[tabId]?.length ?? 0) === 0 &&
    [
      layout?.ptyIdsByLeafId,
      layout?.scrollbackRefsByLeafId,
      layout?.buffersByLeafId,
      state.localOnlyScrollbackByTabId[tabId]
    ].some(hasEntries)
  )
}

/** As the removal does: a project's missing workspaces go with it unless a host keeps the project. */
function removesKeptTextsOf(
  state: LostTextsState,
  targets: readonly WorktreePurgeTarget[],
  projects: readonly RemovedProject[] | undefined
): (workspaceKey: string) => boolean {
  if (!projects) {
    const ids = new Set(targets.map(({ id }) => id))
    return (key) => ids.has(key)
  }
  const repoIds = new Set(projects.map(({ repoId }) => repoId))
  for (const repo of state.repos) {
    const isRemoved = projects.some(
      ({ repoId, hostId }) => repoId === repo.id && hostId === getRepoExecutionHostId(repo)
    )
    if (!isRemoved) {
      repoIds.delete(repo.id)
    }
  }
  return (key) => repoIds.has(getRepoIdFromWorktreeId(key))
}

export function collectRemovalLostTexts(
  state: LostTextsState,
  targets: readonly WorktreePurgeTarget[],
  projects?: readonly RemovedProject[],
  removedTwinIds: RemovedTwinEntityIds = {}
): RemovalLostTexts {
  const draftKeys = captureWorkspaceChatDraftKeys(
    state,
    targets.map(({ id, hostId }) => ({
      workspaceId: id,
      executionHostId: hostId,
      ...(removedTwinIds[id] ? { onlyEntityIds: new Set(removedTwinIds[id]) } : {})
    }))
  )
  return {
    chatDrafts: countWorkspaceChatDrafts(draftKeys),
    // Two hosts can share a workspace id, and its tabs.
    savedTerminals: [...new Set(targets.map(({ id }) => id))]
      .flatMap((id) =>
        (state.tabsByWorktree[id] ?? []).filter(
          (tab) => removedTwinIds[id]?.includes(tab.id) ?? true
        )
      )
      .filter(({ id }) => hasSavedTerminalText(state, id)).length,
    keptFiles: textsOfRemovedWorkspaces(
      state.strandedEditorDrafts,
      removesKeptTextsOf(state, targets, projects)
    ).map((file) => file.relativePath || file.filePath)
  }
}

/** One sentence per kind of text that is there. */
export function removalLostTextLines(
  { chatDrafts, savedTerminals, keptFiles }: RemovalLostTexts,
  t: Translate = translate
): string[] {
  return [
    ...(chatDrafts > 0
      ? [
          t(
            'components.workspace.delete.lostTexts.chatDrafts',
            '{{count}} unsent chat messages will be deleted.',
            {
              count: chatDrafts,
              defaultValue_one: '{{count}} unsent chat message will be deleted.'
            }
          )
        ]
      : []),
    ...(savedTerminals > 0
      ? [
          t(
            'components.workspace.delete.lostTexts.savedTerminals',
            'The saved text of {{count}} terminals will be deleted.',
            {
              count: savedTerminals,
              defaultValue_one: 'The saved text of {{count}} terminal will be deleted.'
            }
          )
        ]
      : []),
    ...(keptFiles.length > 0
      ? [
          t(
            'components.workspace.delete.lostTexts.keptFiles',
            'Unsaved edits in {{count}} files, kept from a missing workspace, will be deleted: {{files}}',
            {
              count: keptFiles.length,
              files: listUnsavedFileNames(keptFiles, t),
              defaultValue_one:
                'Unsaved edits in {{count}} file, kept from a missing workspace, will be deleted: {{files}}'
            }
          )
        ]
      : [])
  ]
}

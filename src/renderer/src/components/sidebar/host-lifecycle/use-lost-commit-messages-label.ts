import { useEffect, useSyncExternalStore } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { recomputeOn } from '@/lib/recompute-on'
import { ownWorkspaceKeys } from '@/lib/workspace/ownership/own-workspace-entries'
import { countCommitMessagesOfRemovedHost } from '@/lib/source-control/drafts/source-control-commit-draft-session'
import { hydrateNativeChatComposerDrafts } from '@/store/native-chat/drafts/native-chat-composer-draft-load'
import {
  getNativeChatComposerDraftInventoryVersion,
  subscribeToNativeChatComposerDraftInventory
} from '@/store/native-chat/drafts/native-chat-composer-draft-memory'
import { getKnownRepoWorktreeIds } from '@/store/repos/repo-worktree-ids'
import type { AppState } from '@/store/types'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import {
  selectDetectedWorktreesByRepo,
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { folderWorkspaceKey, parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'

function listedWorkspaceIds(
  state: Pick<
    AppState,
    | 'worktreesByRepo'
    | 'detectedWorktreesByRepo'
    | 'folderWorkspaces'
    | 'restoredRuntimeHostIdByWorkspaceSessionKey'
    | 'tabsByWorktree'
  >
): ReadonlySet<string> {
  return new Set([
    ...[
      ...Object.keys(selectWorktreesByRepo(state)),
      ...Object.keys(selectDetectedWorktreesByRepo(state))
    ].flatMap((repoId) => getKnownRepoWorktreeIds(state, repoId)),
    ...selectFolderWorkspaces(state).map(({ id }) => folderWorkspaceKey(id)),
    // Removal also clears workspaces known only from a saved session or open tabs.
    ...[
      ...Object.keys(state.restoredRuntimeHostIdByWorkspaceSessionKey),
      ...ownWorkspaceKeys(state.tabsByWorktree)
    ].map((key) => {
      const scope = parseWorkspaceKey(key)
      return scope?.type === 'worktree' ? scope.worktreeId : key
    })
  ])
}

/** Says how many commit messages go when this host and its workspaces are removed; null when none do. */
export function useLostCommitMessagesLabel(hostId: ExecutionHostId | null): string | null {
  const t = useTranslate()
  // Drafts live outside the store, so late loading or another window's writes recount them.
  const draftVersion = useSyncExternalStore(
    subscribeToNativeChatComposerDraftInventory,
    getNativeChatComposerDraftInventoryVersion
  )
  useEffect(() => {
    if (hostId) {
      void hydrateNativeChatComposerDrafts()
    }
  }, [hostId])
  const count = useAppStoreFields(
    [
      'worktreesByRepo',
      'detectedWorktreesByRepo',
      'folderWorkspaces',
      'restoredRuntimeHostIdByWorkspaceSessionKey',
      'tabsByWorktree'
    ],
    (s) =>
      recomputeOn([draftVersion], () =>
        hostId ? countCommitMessagesOfRemovedHost(hostId, listedWorkspaceIds(s)) : 0
      )
  )
  return count > 0
    ? t(
        'components.workspace.delete.lostTexts.commitMessages',
        '{{count}} unsent commit messages will be deleted.',
        {
          count,
          defaultValue_one: '{{count}} unsent commit message will be deleted.'
        }
      )
    : null
}

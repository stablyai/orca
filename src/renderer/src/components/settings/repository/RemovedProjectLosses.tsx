import { useMemo } from 'react'
import type { WorktreePurgeTarget } from '@/store/slices/worktrees/teardown/purge/worktree-purge-target'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useTranslate } from '@/i18n/use-translate'
import { countOpenChatTabs } from '@/store/repos/repo-worktree-ids'
import { projectRemovalTargets } from '@/components/sidebar/workspace-actions/deletion/removal-unsaved-files'
import {
  useRemovalLostTextLines,
  useRemovedTwinEntityIds
} from '@/components/sidebar/workspace-actions/deletion/use-removal-lost-texts'
import { wslMoveOpenChatsClose } from '@/components/wsl-move/move-dialog/wsl-move-left-out-copy'
import type { ProjectHostSetup } from '#shared/project/project-types'

/** Chats and texts that go with a project. Mounted only in the open dialog: it reads live tabs. */
export function RemovedProjectLosses({
  setups
}: {
  setups: readonly ProjectHostSetup[]
}): React.JSX.Element {
  const t = useTranslate()
  const projects = useMemo(() => setups.map(({ repoId, hostId }) => ({ repoId, hostId })), [setups])
  // As one string, so listing changes in other projects don't render this again.
  const targetsJson = useAppStoreFields(['worktreesByRepo', 'detectedWorktreesByRepo'], (s) =>
    JSON.stringify(projectRemovalTargets(s, projects))
  )
  const targets = useMemo((): WorktreePurgeTarget[] => JSON.parse(targetsJson), [targetsJson])
  const removedTwinIds = useRemovedTwinEntityIds(targets)
  const openChatCount = useAppStoreFields(['unifiedTabsByWorktree'], (s) =>
    countOpenChatTabs(
      s,
      targets.map(({ id }) => id),
      removedTwinIds
    )
  )
  const lines = [
    ...(openChatCount > 0 ? [wslMoveOpenChatsClose(openChatCount, t)] : []),
    ...useRemovalLostTextLines(targets, projects, removedTwinIds)
  ]
  return (
    <>
      {lines.map((line) => (
        <p key={line} className="mt-3 font-medium wrap-anywhere text-foreground">
          {line}
        </p>
      ))}
    </>
  )
}

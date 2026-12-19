import { useEffect, useState } from 'react'
import { FolderOpen } from 'lucide-react'
import { useShallow } from '@/store/shallow'
import { useTranslate } from '@/i18n/use-translate'
import { runtimeTargetForWorkspaceOwner } from '@/lib/workspace/ownership/resolve-owner'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { getRuntimeGitStatus } from '@/runtime/source-control/git/runtime-git-status-client'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import {
  getRepoExecutionHostId,
  parseRoutableExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { countWorkspaceChangedFiles } from '../metadata/WorktreeCardCachedChanges'
import { DetailHeader } from '../metadata/WorktreeCardMetadataControls'
import {
  WorktreeCardDetailSection,
  WorktreeCardDetailSectionContent
} from './WorktreeCardDetailSection'

export function WorktreeCardFolderDetails({
  workspace,
  repo,
  open
}: {
  workspace: Worktree
  repo?: Repo
  open: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const { id, path, runtimeOwnerEnvironmentId } = workspace
  const repoHostId = repo?.executionHostId
    ? parseRoutableExecutionHostId(repo.executionHostId)?.id
    : repo && getRepoExecutionHostId(repo)
  const hostId =
    workspace.hostId ??
    (runtimeOwnerEnvironmentId ? toRuntimeExecutionHostId(runtimeOwnerEnvironmentId) : repoHostId)
  const isGit = repo !== undefined && repo.kind !== 'folder'
  const connectionId = repo?.connectionId ?? undefined
  const target = useAppStoreFieldsWhen(
    isGit && open && hostId !== undefined,
    workspaceOwnerKeys,
    useShallow((state) =>
      hostId ? runtimeTargetForWorkspaceOwner(state, { workspaceId: id, hostId }) : null
    ),
    null
  )
  const key = JSON.stringify([id, hostId, path, connectionId, target])
  const [result, setResult] = useState<{ key: string; count: number | null } | null>(null)

  useEffect(() => {
    if (!target) {
      return
    }
    const controller = new AbortController()
    void getRuntimeGitStatus(
      { target, worktreeId: id, worktreePath: path, connectionId },
      { admissionTier: 'background', includeLineStats: false, signal: controller.signal }
    )
      .then((status) => {
        if (!controller.signal.aborted) {
          const count =
            !status.didHitLimit && status.readError === undefined
              ? countWorkspaceChangedFiles(status.entries)
              : null
          setResult({ key, count })
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setResult({ key, count: null })
        }
      })
    return () => controller.abort()
  }, [connectionId, id, key, path, target])

  return (
    <WorktreeCardDetailSection>
      <DetailHeader
        icon={<FolderOpen className="size-3.5" aria-hidden="true" />}
        label={t('sidebar.worktreeCardsIntroNotice.elements.folderPath', 'Folder path')}
      />
      <WorktreeCardDetailSectionContent className="space-y-1">
        <div className="break-all font-mono text-2xs text-foreground">{path}</div>
        {target && result?.key === key && result.count !== null ? (
          <div className="text-2xs text-muted-foreground">
            {t(
              'auto.components.editor.CombinedDiffViewer.changedFiles',
              '{{count}} changed files',
              {
                count: result.count,
                defaultValue_one: '{{count}} changed file'
              }
            )}
          </div>
        ) : null}
      </WorktreeCardDetailSectionContent>
    </WorktreeCardDetailSection>
  )
}

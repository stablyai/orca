import { useEffect, useState, useSyncExternalStore } from 'react'
import { FolderOpen } from 'lucide-react'
import { useShallow } from '@/store/shallow'
import { useTranslate } from '@/i18n/use-translate'
import { resolveOwner } from '@/lib/workspace/ownership/resolve-owner'
import { hostRouteForAuthority } from '@/runtime/rpc/targets/runtime-client-target'
import { runtimeEnvironmentPairingId } from '@/runtime/hosts/teammate-views/teammate-view-environment'
import {
  getRuntimeEnvironmentRevision,
  onRuntimeEnvironmentRevisionsPublished,
  runtimeEnvironmentLifetime
} from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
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

function subscribeWithoutPairing(): () => void {
  return () => {}
}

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
  const target = useAppStoreFieldsWhen(
    isGit && open && hostId !== undefined,
    workspaceOwnerKeys,
    useShallow((state) => {
      if (!hostId) {
        return null
      }
      const owner = resolveOwner(state, { workspaceId: id, hostId })
      // Git status only runs on the serving endpoint, never at its SSH location.
      return owner.kind === 'resolved' && owner.owner.at === 'local'
        ? hostRouteForAuthority(owner.owner).target
        : null
    }),
    null
  )
  const key = JSON.stringify([id, hostId, path, target])
  const pairingId =
    target?.kind === 'environment' ? runtimeEnvironmentPairingId(target.environmentId) : null
  // The lifetime survives same-host rotations, not replacement of the machine behind the ID.
  const pairing = useSyncExternalStore(
    pairingId === null ? subscribeWithoutPairing : onRuntimeEnvironmentRevisionsPublished,
    () =>
      pairingId !== null && getRuntimeEnvironmentRevision(pairingId) !== undefined
        ? runtimeEnvironmentLifetime(pairingId).signal
        : null,
    () => null
  )
  const [result, setResult] = useState<{
    key: string
    pairing: AbortSignal | null
    count: number | null
  } | null>(null)

  useEffect(() => {
    setResult(null)
    if (!open || !target || (pairingId !== null && !pairing)) {
      return
    }
    const controller = new AbortController()
    const signal = pairing ? AbortSignal.any([controller.signal, pairing]) : controller.signal
    void getRuntimeGitStatus(
      { target, worktreeId: id, worktreePath: path },
      { admissionTier: 'background', includeLineStats: false, includeUpstreamStatus: false, signal }
    )
      .then((status) => {
        if (!signal.aborted) {
          const count =
            !status.didHitLimit && status.readError === undefined
              ? countWorkspaceChangedFiles(status.entries)
              : null
          setResult({ key, pairing, count })
        }
      })
      .catch(() => {
        if (!signal.aborted) {
          setResult({ key, pairing, count: null })
        }
      })
    return () => controller.abort()
  }, [id, key, open, pairing, pairingId, path, target])

  return (
    <WorktreeCardDetailSection>
      <DetailHeader
        icon={<FolderOpen className="size-3.5" aria-hidden="true" />}
        label={t('sidebar.worktreeCardsIntroNotice.elements.folderPath', 'Folder path')}
      />
      <WorktreeCardDetailSectionContent className="space-y-1">
        <div className="break-all font-mono text-2xs text-foreground">{path}</div>
        {open &&
        target &&
        result?.key === key &&
        result.pairing === pairing &&
        !pairing?.aborted &&
        result.count !== null ? (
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

import { useMemo, useRef, useState } from 'react'
import { LoaderCircle } from 'lucide-react'
import { toast } from 'sonner'
import { runtimeEnvironmentPairingId } from '@/runtime/hosts/teammate-views/teammate-view-environment'
import { captureRuntimeEnvironmentMachine } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import { readIpcErrorDetailOrName } from '@/runtime/errors/ipc-error'
import { Button } from '@/components/ui/button'
import { Collapse } from '@/components/ui/collapse'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel } from '@/components/ui/dialog-parts'
import {
  isCurrentRefreshFailure,
  watchWorktreeScans
} from '@/store/slices/worktrees/listing/worktree-refresh-result'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { getWorktreeOnHostFromState } from '@/store/workspaces/selection/worktree-on-host-selector'
import { isPathInsideOrEqual } from '#shared/file-access/cross-platform-path'
import { RemovalUnsavedFilesNotice } from './RemovalUnsavedFilesNotice'
import { cloudVmsTooSentence } from './delete-worktree-dialog-copy'
import { useLostCloudVms } from './cloud-vm-loss'
import { confirmUnsavedDiscard } from '@/store/slices/worktrees/teardown/removed-workspace-unsaved-files'
import { useAppStore } from '@/store'
import { previewNestedWorktreeRemoval } from '@/store/slices/worktrees/teardown/preview-nested-worktree-removal'
import { useTranslate } from '@/i18n/use-translate'
import { composeWorktreeId, getRepoIdFromWorktreeId } from '#shared/worktree/id'
import type { GitWorktreeInfo, Worktree } from '#shared/worktree/types'
import type { WorktreeRemovalTarget } from '#shared/worktree/removal/removal'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { leaveActiveWorktreeBeingDeleted } from '@/lib/workspace/activation/active-worktree-removal-successor'
import { cn } from '@/lib/class-names'
import { runWithFinally } from '@/lib/run-with-finally'
import { worktreeOwnerMatchesHost } from '@/lib/workspace/ownership/workspace-catalog-owner-index'
import { resolveQualifiedIndexedRepoOwnerForHost } from '@/lib/workspace/ownership/repo-owner-index'
import { resolveExactWorktreeRoute } from '@/lib/workspace/ownership/worktree-owner-route'
import {
  canonicalExecutionHostId,
  getRepoSshConnectionId,
  parseExecutionHostId,
  getSshTargetIdForExecutionHost,
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'

export function DeleteNestedWorktreesDialog({
  target,
  worktreeName,
  onDeleted,
  dismissToast
}: {
  target: WorktreeRemovalTarget
  worktreeName: string
  onDeleted?: () => void
  dismissToast: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const [plan, setPlan] = useState<GitWorktreeInfo[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [deleting, setDeleting] = useState(false)
  const request = useRef(0)
  const listed = useAppStoreKeyWhen(open, 'worktreesByRepo', getIndexedAllWorktrees, null)
  // Nested worktrees must share the parent’s host and lie inside its folder.
  const unsavedTargets = useMemo(() => {
    const hostId = target.executionHostId ?? undefined
    const rows = listed ?? []
    const onHost = (row: Worktree): boolean =>
      !hostId || row.hostId === hostId || (!row.hostId && worktreeOwnerMatchesHost(row, hostId))
    const parent = rows.find((row) => row.id === target.id && onHost(row))
    return parent
      ? rows
          .filter((row) => onHost(row) && isPathInsideOrEqual(parent.path, row.path))
          .map((row) => ({ id: row.id, hostId: row.hostId ?? hostId }))
      : [{ id: target.id, hostId }]
  }, [target, listed])
  const cloudVmTargets = useMemo(() => {
    const owners = unsavedTargets.filter(({ id }) => id === target.id)
    // The plan also names nested worktrees that Orca doesn't list.
    const planned = (plan ?? []).map(({ path }) => ({
      id: composeWorktreeId(getRepoIdFromWorktreeId(target.id), path),
      hostId: owners[0]?.hostId
    }))
    return { owners, all: [...unsavedTargets, ...planned] }
  }, [plan, target.id, unsavedTargets])
  // Only the workspace asked for can take its VM along.
  const cloudVms = useLostCloudVms(cloudVmTargets.all, open, { owners: cloudVmTargets.owners })

  const review = async (): Promise<void> => {
    const generation = ++request.current
    setOpen(true)
    setPlan(null)
    setError(null)
    try {
      const result = await previewNestedWorktreeRemoval(
        target,
        t(
          'auto.components.sidebar.DeleteNestedWorktreesDialog.unsupportedHost',
          'This host does not support nested worktree deletion.'
        )
      )
      if (generation === request.current) {
        setPlan(result)
      }
    } catch (failure) {
      if (generation === request.current) {
        setError(readIpcErrorDetailOrName(failure))
      }
    }
  }

  const remove = async (): Promise<void> => {
    if (!plan || deleting) {
      return
    }
    const confirmedDiscards = confirmUnsavedDiscard(useAppStore.getState, unsavedTargets)
    setDeleting(true)
    setOpen(false)
    setError(null)
    const state = useAppStore.getState()
    const repoId = getRepoIdFromWorktreeId(target.id)
    // A paired browser still lists its server's local repo under the local host.
    const hostId = target.executionHostId ?? undefined
    const owner = getWorktreeOnHostFromState(state, target.id, hostId) ?? {
      id: target.id,
      repoId,
      hostId
    }
    const route = resolveExactWorktreeRoute(state, owner)
    const via = route.kind === 'resolved' && route.route.runtimeEnvironmentId
    const listingHost = via
      ? toRuntimeExecutionHostId(via)
      : canonicalExecutionHostId(owner.hostId ?? LOCAL_EXECUTION_HOST_ID)
    const host = parseExecutionHostId(listingHost)
    const pairingId = host?.kind === 'runtime' && runtimeEnvironmentPairingId(host.environmentId)
    const machine = pairingId ? captureRuntimeEnvironmentMachine(pairingId) : null
    const serverRepo =
      listingHost && resolveQualifiedIndexedRepoOwnerForHost(state.repos, repoId, listingHost)
    const connectionId =
      getSshTargetIdForExecutionHost(owner.hostId) ??
      (serverRepo?.kind === 'resolved' ? getRepoSshConnectionId(serverRepo.owner) : null)
    const nestedRows = plan.slice(0, -1).flatMap((item) => {
      const row = getWorktreeOnHostFromState(state, composeWorktreeId(repoId, item.path), hostId)
      return row ? [row] : []
    })
    appStoreActions.markWorktreesDeleting(nestedRows)
    let refreshAfterRemoval = true
    let removalError: string | undefined
    const failed = (description: string): void => {
      removalError = description
      setPlan(null)
      toast.error(
        t('auto.components.sidebar.delete.worktree.flow.ae57cbf6e4', 'Failed to delete workspace'),
        { description }
      )
    }
    await runWithFinally(
      async () => {
        try {
          const removal = appStoreActions.removeWorktree(target, true, {
            approvedNestedWorktrees: plan,
            confirmedDiscards
          })
          // Leave once the parent is marked deleting too, so neither it nor a nested row becomes the successor.
          leaveActiveWorktreeBeingDeleted([...nestedRows, owner])
          const result = await removal
          if (!result.ok) {
            failed(result.error)
            return
          }
          dismissToast()
          if (result.replacementCheckoutAtPath) {
            refreshAfterRemoval = false
            return
          }
          onDeleted?.()
        } catch (failure) {
          failed(readIpcErrorDetailOrName(failure))
        }
      },
      async () => {
        if (refreshAfterRemoval) {
          const stopWatching = watchWorktreeScans(repoId, listingHost)
          await runWithFinally(async () => {
            let description: string | undefined
            try {
              const listings = await appStoreActions.fetchAllWorktrees()
              const failure = listings.find(
                (entry) =>
                  entry.repoId === repoId &&
                  canonicalExecutionHostId(entry.hostId) === listingHost &&
                  entry.failure?.connectionId === connectionId
              )?.failure
              if (failure && isCurrentRefreshFailure(useAppStore.getState(), failure)) {
                description = readIpcErrorDetailOrName(failure.error)
              }
            } catch (failure) {
              description = readIpcErrorDetailOrName(failure)
            }
            if (description && description !== removalError && (!machine || machine.isCurrent())) {
              toast.error(
                host?.kind === 'runtime'
                  ? t(
                      'worktree.nestedRemoval.pairedRefreshFailed',
                      'Could not refresh a workspace list on this host'
                    )
                  : t(
                      'worktree.nestedRemoval.refreshFailed',
                      'Could not refresh the workspace list'
                    ),
                { description }
              )
            }
          }, stopWatching)
        }
        for (const row of nestedRows) {
          appStoreActions.clearWorktreeDeleteState(row.id, row.hostId)
        }
        setDeleting(false)
      }
    )
  }

  return (
    <>
      <Button
        type="button"
        variant="destructive"
        size="sm"
        disabled={deleting}
        onClick={() => void review()}
      >
        {deleting ? <LoaderCircle className="size-4 animate-spin" /> : null}
        {deleting
          ? t('worktree.nestedRemoval.deleting', 'Deleting…')
          : t('worktree.delete.allVerb', 'Delete all')}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (deleting) {
            return
          }
          ++request.current
          setOpen(next)
        }}
      >
        <DialogContent
          size="list"
          surface="security"
          scrollable
          initialFocus="cancel"
          showCloseButton={!deleting}
        >
          <DialogHeader>
            <DialogTitle>{t('common.delete', 'Delete')}</DialogTitle>
            <DialogDescription>
              {t(
                'worktree.nestedRemoval.description',
                'This permanently deletes "{{name}}", every nested worktree listed below, and all files inside them, including uncommitted changes. Their terminals and agents will be stopped.',
                { name: worktreeName }
              )}{' '}
              {cloudVms.atRisk.length > 0 ? (
                <span
                  aria-live="polite"
                  className={cn(
                    (!plan || cloudVms.checking || cloudVms.lost.size === 0) && 'invisible'
                  )}
                >
                  {cloudVmsTooSentence(cloudVms.atRisk.length, t)}
                </span>
              ) : null}
            </DialogDescription>
          </DialogHeader>
          <div className="min-w-0">
            {plan ? (
              <ul className="scrollbar-sleek max-h-48 min-h-24 space-y-1 overflow-y-auto rounded-md border border-border/70 bg-muted/35 px-3 py-2 text-xs">
                {plan.map((item) => (
                  <li
                    key={item.path}
                    className="min-w-0 border-b border-border/50 py-1 last:border-0"
                  >
                    <div className="break-all font-medium text-foreground">
                      {item.branch.replace(/^refs\/heads\//, '') ||
                        t('worktree.nestedRemoval.detached', 'Detached HEAD')}
                    </div>
                    <div className="mt-0.5 break-all text-muted-foreground">{item.path}</div>
                  </li>
                ))}
              </ul>
            ) : !error ? (
              <div
                role="status"
                className="flex min-h-24 items-center justify-center gap-2 rounded-md border border-border/70 bg-muted/35 px-3 py-2 text-sm text-muted-foreground"
              >
                <LoaderCircle className="size-4 animate-spin" />
                {t('worktree.nestedRemoval.loading', 'Checking nested worktrees…')}
              </div>
            ) : null}
            <Collapse open={Boolean(error)}>
              {error ? (
                <p
                  role="alert"
                  className={cn('break-all text-sm text-destructive', plan && 'pt-3')}
                >
                  {error}
                </p>
              ) : null}
            </Collapse>
          </div>
          <RemovalUnsavedFilesNotice targets={unsavedTargets} enabled={open} />
          <DialogFooter>
            <DialogCancel disabled={deleting}>
              {t('worktree.nestedRemoval.cancel', 'Cancel')}
            </DialogCancel>
            {error && !plan ? (
              <Button variant="outline" onClick={() => void review()}>
                {t('worktree.nestedRemoval.retry', 'Review again')}
              </Button>
            ) : (
              <Button
                variant="destructive"
                disabled={!plan || cloudVms.checking || cloudVms.confirming || deleting}
                onClick={() => cloudVms.confirm(() => void remove())}
              >
                {deleting ? <LoaderCircle className="size-4 animate-spin" /> : null}
                {deleting
                  ? t('worktree.nestedRemoval.deleting', 'Deleting…')
                  : t('common.delete', 'Delete')}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

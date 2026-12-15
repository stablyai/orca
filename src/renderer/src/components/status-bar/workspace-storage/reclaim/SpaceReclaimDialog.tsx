import { useAppStore } from '@/store/index'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useCallback, useState } from 'react'
import { toast } from 'sonner'
import { RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogError } from '@/components/ui/dialog-parts'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { getWorktreeOnHostFromState } from '@/store/workspaces/selection/worktree-on-host-selector'
import { runWorktreeBatchDelete } from '../../../sidebar/workspace-actions/deletion/delete-worktree-flow'
import { toWorktreeDeleteIdentities } from '../../../sidebar/workspace-actions/deletion/worktree-delete-request'
import { formatBytes } from '../../../../../../shared/text/format-bytes'
import { normalizeSpaceReclaimIdleDays } from '../../../../../../shared/workspace-disk-space/space-reclaim-classify'
import type { SpaceReclaimCandidate } from '../../../../../../shared/workspace-disk-space/space-reclaim-types'
import { applySpaceReclaimOnHost } from './space-reclaim-client'
import { SpaceReclaimConfirm } from './space-reclaim-confirm'
import { SpaceReclaimDiskLine, SpaceReclaimHostHeader } from './space-reclaim-host-header'
import { SpaceReclaimList } from './space-reclaim-list'
import { useSpaceReclaimOpen } from './space-reclaim-open-store'
import { useSpaceReclaimHosts } from './use-space-reclaim-hosts'
import { useSpaceReclaimScan } from './use-space-reclaim-scan'

/** "Free up space": what fills the picked host's disk and what may safely go. */
export function SpaceReclaimDialog(): React.JSX.Element {
  const t = useTranslate()
  const hostId = useSpaceReclaimOpen((s) => s.hostId)
  const open = useSpaceReclaimOpen((s) => s.open)
  const close = useSpaceReclaimOpen((s) => s.close)
  const idleDays = useAppStoreFields(['settings'], (s) =>
    normalizeSpaceReclaimIdleDays(s.settings?.workspaceSpaceReclaimIdleDays)
  )
  const updateSettings = appStoreActions.updateSettings
  const hosts = useSpaceReclaimHosts()
  const { scanning, scan, rescan, dropCandidate } = useSpaceReclaimScan(hostId, idleDays)
  const [confirming, setConfirming] = useState<SpaceReclaimCandidate | null>(null)
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(new Set())
  const hostName = hosts.find((host) => host.id === hostId)?.name ?? ''

  const removeWorktree = useCallback(
    (candidate: SpaceReclaimCandidate) => {
      const state = useAppStore.getState()
      const row =
        hostId && candidate.worktreeId
          ? getWorktreeOnHostFromState(state, candidate.worktreeId, hostId)
          : undefined
      if (!row) {
        toast.error(
          t('workspaceSpace.reclaim.notListed', 'Orca no longer lists this workspace. Scan again.')
        )
        return
      }
      // The existing removal path: its own confirmation, archive hooks and branch handling.
      runWorktreeBatchDelete(toWorktreeDeleteIdentities([row]), {
        forceConfirm: true,
        onDeleted: () => dropCandidate(candidate.id)
      })
    },
    [dropCandidate, hostId, t]
  )

  const scanId = scan?.kind === 'ok' ? scan.result.scanId : null
  const applyOnHost = useCallback(
    (candidate: SpaceReclaimCandidate) => {
      if (!hostId || !scanId) {
        return
      }
      setBusyIds((ids) => new Set([...ids, candidate.id]))
      void applySpaceReclaimOnHost(hostId, scanId, candidate.id).then((result) => {
        setBusyIds((ids) => new Set([...ids].filter((id) => id !== candidate.id)))
        if (result.ok) {
          dropCandidate(candidate.id)
          toast.success(
            t('workspaceSpace.reclaim.freed', 'Freed {{size}} on {{host}}', {
              size: formatBytes(result.freedBytes ?? 0),
              host: hostName
            })
          )
        } else {
          toast.error(t('workspaceSpace.reclaim.notRemoved', 'Not removed'), {
            description: result.message
          })
        }
      })
    },
    [dropCandidate, hostId, hostName, scanId, t]
  )

  const result = scan?.kind === 'ok' ? scan.result : null
  return (
    <Dialog open={hostId !== null} onOpenChange={(next) => (next ? undefined : close())}>
      {hostId ? (
        <DialogContent size="review" data-space-reclaim-dialog="">
          <DialogHeader>
            <DialogTitle>
              {t('workspaceSpace.reclaim.title', 'Free up space on {{host}}', { host: hostName })}
            </DialogTitle>
            <DialogDescription>
              {t(
                'workspaceSpace.reclaim.description',
                'Idle worktrees, folders Orca no longer tracks and caches. Work that is not committed and pushed is never offered.'
              )}
            </DialogDescription>
          </DialogHeader>
          <div className="flex items-center justify-between gap-2">
            <SpaceReclaimHostHeader
              hostId={hostId}
              hosts={hosts}
              idleDays={idleDays}
              onHostChange={open}
              onIdleDaysChange={(days) =>
                void updateSettings({ workspaceSpaceReclaimIdleDays: days })
              }
            />
            <Button variant="ghost" size="xs" disabled={scanning} onClick={rescan}>
              <RefreshCw className={scanning ? 'animate-spin' : undefined} />
              {scanning
                ? t('workspaceSpace.reclaim.scanning', 'Scanning…')
                : t('workspaceSpace.compact.rescan', 'Rescan')}
            </Button>
          </div>
          <SpaceReclaimDiskLine disk={result?.disk ?? null} />
          {scan?.kind === 'needs-update' ? (
            <p className="text-sm text-muted-foreground">
              {t('workspaceSpace.reclaim.needsUpdate', 'Space on {{host}} needs an Orca update', {
                host: hostName
              })}
            </p>
          ) : null}
          {scan?.kind === 'error' ? (
            <DialogError onRetry={rescan}>{scan.message}</DialogError>
          ) : null}
          {result ? (
            <div className="scrollbar-sleek max-h-[55vh] min-h-24 overflow-y-auto pr-1">
              <SpaceReclaimList
                candidates={result.candidates}
                busyIds={busyIds}
                onAction={(candidate) =>
                  candidate.action === 'remove-worktree'
                    ? removeWorktree(candidate)
                    : setConfirming(candidate)
                }
              />
            </div>
          ) : scanning ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              {t('workspaceSpace.reclaim.scanningLong', 'Measuring idle worktrees and caches…')}
            </p>
          ) : null}
          <SpaceReclaimConfirm
            candidate={confirming}
            hostName={hostName}
            onCancel={() => setConfirming(null)}
            onConfirm={(candidate) => {
              setConfirming(null)
              applyOnHost(candidate)
            }}
          />
        </DialogContent>
      ) : null}
    </Dialog>
  )
}

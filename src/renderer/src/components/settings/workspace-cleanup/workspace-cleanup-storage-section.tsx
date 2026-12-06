import { Loader2 } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  AgentStorageOverview,
  AgentStorageTotals
} from '../../../../../shared/workspace-cleanup/workspace-cleanup-profile-storage'
import { formatBytes } from '../../../../../shared/text/format-bytes'
import { Button } from '../../ui/button'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { useWorkspaceCleanupProfileStorage } from './use-workspace-cleanup-profile-storage'
import { WorkspaceCleanupStorageReclaim } from './workspace-cleanup-storage-reclaim'

type StorageRow = AgentStorageTotals & { name: string; members: string[] }

function storageRows(overview: AgentStorageOverview): StorageRow[] {
  const groups = new Map<string, StorageRow>()
  for (const entry of overview.entries) {
    const name = entry.name.endsWith('-accounts')
      ? 'accounts'
      : /^(cache|code cache|gpucache|dawn.*cache|service worker)$/i.test(entry.name)
        ? 'caches'
        : entry.name
    let row = groups.get(name)
    if (!row) {
      row = { name, members: [], referencedBytes: 0, uniqueAllocatedBytes: 0, skippedEntries: 0 }
      groups.set(name, row)
    }
    row.members.push(entry.name)
    row.referencedBytes += entry.referencedBytes
    row.uniqueAllocatedBytes += entry.uniqueAllocatedBytes
    row.skippedEntries += entry.skippedEntries
  }
  return [...groups.values()].sort((a, b) => b.uniqueAllocatedBytes - a.uniqueAllocatedBytes)
}

export function WorkspaceCleanupStorageSection({
  owner
}: {
  owner: RuntimeClientTarget
}): React.JSX.Element {
  const t = useTranslate()
  const {
    status,
    unsupported,
    failure,
    busy,
    start,
    supportsTemporaryCleanup,
    supportsScratchCleanup,
    previewTemporaryCleanup,
    cleanupTemporary
  } = useWorkspaceCleanupProfileStorage(owner)
  const result = status?.result
  const rows = result ? storageRows(result) : []
  const visible = rows.slice(0, 12)
  const rest = rows.slice(12)
  const labels: Record<string, string> = {
    'chat-temporary': t(
      'components.settings.workspaceCleanup.storage.temporary',
      'Chat temporary files'
    ),
    'chat-scratch': t(
      'components.settings.workspaceCleanup.storage.scratch',
      'Chat reports and scratch files'
    ),
    accounts: t('components.settings.workspaceCleanup.storage.accounts', 'Agent account storage'),
    caches: t('components.settings.workspaceCleanup.storage.caches', 'Profile caches')
  }
  return (
    <SettingsGroup
      title={t('components.settings.workspaceCleanup.storage.title', 'Storage on this computer')}
      description={t(
        'components.settings.workspaceCleanup.storage.hostDescription',
        'Profile storage on the selected computer. Workspaces outside this directory are separate; other computers are not included.'
      )}
      action={
        !unsupported ? (
          <Button
            variant="outline"
            size="sm"
            disabled={
              busy || status?.running === true || status?.temporaryCleanup?.running === true
            }
            onClick={start}
          >
            {status?.running ? (
              <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
            ) : null}
            {status?.running
              ? t('components.settings.workspaceCleanup.storage.scanning', 'Measuring…')
              : result
                ? t('components.settings.workspaceCleanup.storage.refresh', 'Refresh sizes')
                : t('components.settings.workspaceCleanup.storage.measure', 'Measure storage')}
          </Button>
        ) : undefined
      }
      wrapAction
    >
      <WorkspaceCleanupStorageReclaim
        key={owner.kind === 'environment' ? owner.environmentId : 'local'}
        supported={supportsTemporaryCleanup}
        supportsScratchCleanup={supportsScratchCleanup}
        busy={busy}
        measurementRunning={status?.running === true}
        job={status?.temporaryCleanup}
        preview={previewTemporaryCleanup}
        cleanup={cleanupTemporary}
      />
      {result &&
      status?.temporaryCleanup?.finishedAt &&
      status.temporaryCleanup.finishedAt > result.measuredAt ? (
        <p className="py-3 text-settings-detail text-muted-foreground">
          {t(
            'components.settings.workspaceCleanup.storage.reclaim.refreshSizes',
            'Cleanup finished after these sizes were measured. Refresh sizes to update the totals.'
          )}
        </p>
      ) : null}
      {unsupported ? (
        <p className="py-3 text-settings-detail text-muted-foreground">
          {t(
            'components.settings.workspaceCleanup.storage.unsupported',
            'Update this computer to inspect its profile storage.'
          )}
        </p>
      ) : null}
      {failure || status?.error ? (
        <p role="alert" className="py-3 text-settings-detail text-destructive">
          {status?.error ??
            t(
              'components.settings.workspaceCleanup.storage.failed',
              'Could not read storage sizes. Try again when the computer is available.'
            )}
        </p>
      ) : null}
      {status?.volume ? (
        <SettingsRow
          label={t('components.settings.workspaceCleanup.storage.volume', 'Profile volume')}
          control={null}
          description={t(
            'components.settings.workspaceCleanup.storage.volumeDetail',
            '{{available}} available · {{free}} free · {{total}} total',
            {
              available: formatBytes(status.volume.availableBytes),
              free: formatBytes(status.volume.freeBytes),
              total: formatBytes(status.volume.totalBytes)
            }
          )}
        />
      ) : null}
      {status && !status.volume && !unsupported ? (
        <p className="py-3 text-settings-detail text-muted-foreground">
          {t(
            'components.settings.workspaceCleanup.storage.volumeUnknown',
            'Volume capacity is unavailable on this computer.'
          )}
        </p>
      ) : null}
      {!result && !unsupported ? (
        <p role="status" className="py-3 text-settings-detail text-muted-foreground">
          {status?.running
            ? t(
                'components.settings.workspaceCleanup.storage.background',
                'Measuring file metadata in the background. You can close this page; the result will be kept.'
              )
            : t(
                'components.settings.workspaceCleanup.storage.empty',
                'Measure storage to locate profile data outside workspace cleanup. Opening this page does not start a scan.'
              )}
        </p>
      ) : null}
      {result ? (
        <>
          <SettingsRow
            label={t(
              'components.settings.workspaceCleanup.storage.measured',
              'Measured profile storage'
            )}
            description={uiDateTimeFormat({ dateStyle: 'medium', timeStyle: 'short' }).format(
              result.measuredAt
            )}
            control={
              <span className="text-sm tabular-nums">
                {result.partial ? '≥ ' : ''}
                {formatBytes(result.totals.uniqueAllocatedBytes)}
              </span>
            }
          />
          {result.partial ? (
            <p className="py-3 text-settings-detail text-muted-foreground">
              {t(
                'components.settings.workspaceCleanup.storage.partial',
                'Partial measurement: some entries could not be read or the scan limit was reached. Sizes shown are lower bounds.'
              )}
            </p>
          ) : null}
          {visible.map((row) => (
            <SettingsRow
              key={row.name}
              label={labels[row.name] ?? row.name}
              description={labels[row.name] ? row.members.join(', ') : undefined}
              control={
                <span className="text-sm tabular-nums">
                  {result.partial || row.skippedEntries ? '≥ ' : ''}
                  {formatBytes(row.uniqueAllocatedBytes)}
                </span>
              }
            />
          ))}
          {rest.length ? (
            <SettingsRow
              label={t(
                'components.settings.workspaceCleanup.storage.other',
                'Other profile entries ({{count}})',
                { count: rest.length }
              )}
              control={
                <span className="text-sm tabular-nums">
                  {result.partial ? '≥ ' : ''}
                  {formatBytes(rest.reduce((sum, row) => sum + row.uniqueAllocatedBytes, 0))}
                </span>
              }
            />
          ) : null}
          <p className="py-3 text-settings-detail text-muted-foreground break-all font-mono">
            {result.stateDirectory}
          </p>
          {result.allocation === 'file-size-fallback' ? (
            <p className="pb-3 text-settings-detail text-muted-foreground">
              {t(
                'components.settings.workspaceCleanup.storage.fallback',
                'This filesystem does not report all allocated blocks. File sizes are used where allocation is unavailable.'
              )}
            </p>
          ) : null}
          <p className="pb-3 text-settings-detail text-muted-foreground">
            {t(
              'components.settings.workspaceCleanup.storage.allocation',
              'Sizes count allocated file blocks and deduplicate hard links within each top-level directory. APFS clones and snapshots can share blocks, so these estimates do not equal space that deleting files would free. Measuring storage does not delete files.'
            )}
          </p>
        </>
      ) : null}
    </SettingsGroup>
  )
}

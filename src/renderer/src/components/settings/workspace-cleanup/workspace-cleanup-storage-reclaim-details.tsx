import { useTranslate } from '@/i18n/use-translate'
import type { WorkspaceCleanupTemporaryPreview } from '../../../../../shared/workspace-cleanup/workspace-cleanup-profile-storage'

export function WorkspaceCleanupStorageHeldSummary({
  blocked
}: {
  blocked: WorkspaceCleanupTemporaryPreview['blocked']
}): React.JSX.Element | null {
  const t = useTranslate()
  if (
    !blocked ||
    (!blocked.activeSessions && !blocked.unverifiedSessions && !blocked.retainedParks)
  ) {
    return null
  }
  return (
    <p className="py-2 text-sm text-muted-foreground">
      {t(
        'components.settings.workspaceCleanup.storage.reclaim.blocked',
        'Sessions kept: {{active}} active, {{unverified}} unverified. Recovery directories kept: {{parks}}.',
        {
          active: blocked.activeSessions,
          unverified: blocked.unverifiedSessions,
          parks: blocked.retainedParks
        }
      )}
    </p>
  )
}

export function WorkspaceCleanupStorageReclaimDetails({
  preview
}: {
  preview: WorkspaceCleanupTemporaryPreview
}): React.JSX.Element {
  const t = useTranslate()
  const parks = preview.retainedParks ?? []
  const checkouts = preview.retainedCheckouts ?? []
  return (
    <>
      <p className="text-sm text-muted-foreground">
        {t(
          'components.settings.workspaceCleanup.storage.reclaim.matches',
          'Eligible: {{count}}. Protected or unverified items kept: {{kept}}.',
          { count: preview.candidates.length, kept: preview.kept }
        )}
      </p>
      <WorkspaceCleanupStorageHeldSummary blocked={preview.blocked} />
      {preview.recoveryArchive ? (
        <p className="py-2 text-sm text-muted-foreground">
          {t(
            'components.settings.workspaceCleanup.storage.reclaim.archivePolicy',
            'Recovery archive: {{used}} GiB of {{budget}} GiB. Records expire after {{days}} days; oldest records expire first when the budget is exceeded.',
            {
              used: (preview.recoveryArchive.bytes / 1024 ** 3).toFixed(1),
              budget: (preview.recoveryArchive.budgetBytes / 1024 ** 3).toFixed(1),
              days: preview.recoveryArchive.retentionDays
            }
          )}
          {preview.recoveryArchive.pending
            ? ` ${t('components.settings.workspaceCleanup.storage.reclaim.archivePending', 'Archive maintenance is incomplete; unverified data is retained.')}`
            : null}
        </p>
      ) : null}
      {preview.incomplete ? (
        <p className="text-sm text-muted-foreground">
          {t(
            'components.settings.workspaceCleanup.storage.reclaim.incomplete',
            'The preview is incomplete. Cleanup will remove only verified eligible data and keep anything it cannot check.'
          )}
        </p>
      ) : null}
      {preview.candidates.length || parks.length || checkouts.length ? (
        <div
          role="list"
          className="max-h-64 overflow-y-auto rounded-md border border-border px-3 scrollbar-sleek"
        >
          {preview.candidates.map((candidate) => (
            <div
              role="listitem"
              key={candidate.path}
              className="space-y-1 border-b border-border py-2 last:border-b-0"
            >
              <p className="break-all font-mono text-xs">{candidate.path}</p>
              <p className="text-xs text-muted-foreground">
                {candidate.reason === 'generated-output'
                  ? t(
                      'components.settings.workspaceCleanup.storage.reclaim.generatedReason',
                      'Reproducible build output'
                    )
                  : candidate.reason === 'chat-removed'
                    ? t(
                        'components.settings.workspaceCleanup.storage.reclaim.chatRemovedReason',
                        'Temporary data from a removed chat'
                      )
                    : t(
                        'components.settings.workspaceCleanup.storage.reclaim.idleReason',
                        'Expired temporary data'
                      )}
              </p>
            </div>
          ))}
          {checkouts.length ? (
            <h4 className="pt-3 text-sm font-medium">
              {t(
                'components.settings.workspaceCleanup.storage.reclaim.checkoutsKept',
                'Temporary checkouts kept'
              )}
            </h4>
          ) : null}
          {checkouts.map((checkout) => (
            <div
              role="listitem"
              key={checkout.path}
              className="space-y-1 border-b border-border py-2 last:border-b-0"
            >
              <p className="break-all font-mono text-xs">{checkout.path}</p>
              <p className="text-xs text-muted-foreground">{checkout.reason}</p>
            </div>
          ))}
          {parks.length ? (
            <h4 className="pt-3 text-sm font-medium">
              {t(
                'components.settings.workspaceCleanup.storage.reclaim.retainedTitle',
                'Recovery directories kept'
              )}
            </h4>
          ) : null}
          {parks.map((park) => (
            <div
              role="listitem"
              key={park.path}
              className="space-y-1 border-b border-border py-2 last:border-b-0"
            >
              <p className="break-all font-mono text-xs">{park.path}</p>
              <p className="break-all text-xs text-muted-foreground">
                {t(
                  'components.settings.workspaceCleanup.storage.reclaim.retainedOriginal',
                  'Original location: {{path}}',
                  { path: park.originalPath }
                )}
              </p>
              <p className="text-xs text-muted-foreground">{park.reason}</p>
            </div>
          ))}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          {t(
            'components.settings.workspaceCleanup.storage.reclaim.noMatches',
            'No temporary data is eligible with these options.'
          )}
        </p>
      )}
    </>
  )
}

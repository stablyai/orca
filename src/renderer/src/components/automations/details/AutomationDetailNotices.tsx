import React from 'react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { Automation } from '../../../../../shared/automations/automation-definition'
import type { AutomationHostCatalogEntry } from '../hosts/automation-host-catalog-types'
import type { AutomationTargetAvailability } from '../hosts/automation-target-availability-types'
import { AutomationRunErrorNotice } from '../automation-page-parts'

export type MissingAutomationTarget = 'workspace' | 'project' | null

function DetailNotice({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-border/50 bg-muted/50 px-3 py-2.5 text-sm text-muted-foreground">
      {children}
    </div>
  )
}

export function AutomationDetailNotices({
  automation,
  hostEntry,
  needsMigration,
  missingTarget,
  runNowAvailability,
  latestRunError,
  isMigrating,
  onEdit,
  onMigrate
}: {
  automation: Automation
  hostEntry?: AutomationHostCatalogEntry | null
  needsMigration: boolean
  missingTarget: MissingAutomationTarget
  runNowAvailability: AutomationTargetAvailability | null
  latestRunError: string | null
  isMigrating?: boolean
  onEdit?: (automation: Automation) => void
  onMigrate?: (automation: Automation) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      {needsMigration ? (
        <DetailNotice>
          <span className="min-w-0">
            {t(
              'auto.components.automations.AutomationDetail.migrateNotice',
              '{{host}} was upgraded to a new remote host. Migrate this automation to keep it running.',
              { host: hostEntry?.label }
            )}
          </span>
          <Button
            variant="secondary"
            size="sm"
            className="shrink-0"
            disabled={isMigrating}
            onClick={() => onMigrate?.(automation)}
          >
            {t('auto.components.automations.AutomationDetail.migrate', 'Migrate')}
          </Button>
        </DetailNotice>
      ) : automation.executionTargetType === 'ssh' ? (
        <DetailNotice>
          {t(
            'auto.components.automations.AutomationDetail.dbef8dc110',
            'This SSH automation runs only while Orca can reach the SSH host. If reconnect needs interactive credentials or the host is unavailable, the run is recorded as skipped.'
          )}
        </DetailNotice>
      ) : null}

      {runNowAvailability?.canRunNow === false && !needsMigration ? (
        <DetailNotice>
          <span className="min-w-0">
            {(runNowAvailability.reason === 'missing-workspace' ||
              runNowAvailability.reason === 'missing-project') &&
            !missingTarget
              ? t(
                  'auto.components.automations.AutomationDetail.checkingTarget',
                  'Checking target availability…'
                )
              : runNowAvailability.message}
          </span>
          {missingTarget && onEdit ? (
            <Button
              variant="secondary"
              size="sm"
              className="shrink-0"
              onClick={() => onEdit(automation)}
            >
              {missingTarget === 'project'
                ? t('auto.components.automations.AutomationDetail.chooseProject', 'Choose project')
                : t(
                    'auto.components.automations.AutomationDetail.chooseWorkspace',
                    'Choose workspace'
                  )}
            </Button>
          ) : null}
        </DetailNotice>
      ) : null}

      {latestRunError ? (
        <AutomationRunErrorNotice
          label={t(
            'auto.components.automations.AutomationDetail.lastRunFailed',
            'Last run failed.'
          )}
          error={latestRunError}
        />
      ) : null}
    </>
  )
}

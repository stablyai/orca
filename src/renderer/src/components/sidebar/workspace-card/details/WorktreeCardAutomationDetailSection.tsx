import React from 'react'
import { CalendarClock, PlayCircle } from 'lucide-react'
import type { AutomationWorkspaceProvenance } from '../../../../../../shared/worktree/types'
import {
  WorktreeCardDetailSection,
  WorktreeCardDetailSectionContent
} from './WorktreeCardDetailSection'
import { DetailHeader, MetadataActionIcon } from '../metadata/WorktreeCardMetadataControls'
import { useTranslate } from '@/i18n/use-translate'
import {
  getAutomationTargetFromHostId,
  listAutomationRunsForTarget,
  listAutomationsForTarget
} from '@/components/automations/hosts/automation-host-client'

type WorktreeCardAutomationDetailSectionProps = {
  provenance: AutomationWorkspaceProvenance
  onOpenAutomation?: (event: React.MouseEvent) => void
  onOpenAutomationRun?: (event: React.MouseEvent) => void
}

type AutomationProvenanceAvailability =
  | { status: 'checking' }
  | { status: 'available'; runAvailable: boolean }
  | { status: 'automation-missing' }
  | { status: 'unavailable' }

/** Whether the automation that made a workspace, and its run, can still be opened. */
export function useAutomationProvenanceAvailability(
  provenance: AutomationWorkspaceProvenance
): AutomationProvenanceAvailability {
  const [availability, setAvailability] = React.useState<AutomationProvenanceAvailability>({
    status: 'checking'
  })

  React.useEffect(() => {
    let cancelled = false
    async function resolveAvailability(): Promise<void> {
      setAvailability({ status: 'checking' })
      try {
        // Automation provenance owns the lookup host; its resulting workspace can live elsewhere.
        const target = getAutomationTargetFromHostId(provenance.hostId)
        const automations = await listAutomationsForTarget(target)
        const automation = automations.find((entry) => entry.id === provenance.automationId)
        if (!automation) {
          if (!cancelled) {
            // Why: a miss proves removal only for a host-recorded owner; a client's label may name another desktop.
            setAvailability({
              status:
                provenance.hostId && provenance.origin !== 'client'
                  ? 'automation-missing'
                  : 'unavailable'
            })
          }
          return
        }
        const runs = await listAutomationRunsForTarget(target, provenance.automationId)
        if (!cancelled) {
          setAvailability({
            status: 'available',
            runAvailable: runs.some((run) => run.id === provenance.automationRunId)
          })
        }
      } catch {
        if (!cancelled) {
          setAvailability({ status: 'unavailable' })
        }
      }
    }

    void resolveAvailability()
    return () => {
      cancelled = true
    }
  }, [provenance.automationId, provenance.automationRunId, provenance.hostId, provenance.origin])

  return availability
}

export function WorktreeCardAutomationDetailSection({
  provenance,
  onOpenAutomation,
  onOpenAutomationRun
}: WorktreeCardAutomationDetailSectionProps): React.JSX.Element {
  const t = useTranslate()
  const availability = useAutomationProvenanceAvailability(provenance)
  const canOpenAutomation = availability.status === 'available'
  const canOpenAutomationRun = availability.status === 'available' && availability.runAvailable

  return (
    <WorktreeCardDetailSection>
      <DetailHeader
        icon={<CalendarClock className="size-3 text-muted-foreground" />}
        label={t('auto.components.sidebar.WorktreeCardMeta.automationHeader', 'Automation')}
        actions={
          <>
            {onOpenAutomation && canOpenAutomation && (
              <MetadataActionIcon
                label={t(
                  'auto.components.sidebar.WorktreeCardMeta.openAutomation',
                  'Open automation'
                )}
                onClick={onOpenAutomation}
              >
                <CalendarClock className="size-3" />
              </MetadataActionIcon>
            )}
            {onOpenAutomationRun && canOpenAutomationRun && (
              <MetadataActionIcon
                label={t('auto.components.sidebar.WorktreeCardMeta.openAutomationRun', 'Open run')}
                onClick={onOpenAutomationRun}
              >
                <PlayCircle className="size-3" />
              </MetadataActionIcon>
            )}
          </>
        }
      />
      <WorktreeCardDetailSectionContent className="space-y-1.5">
        <div className="text-[13px] font-semibold leading-snug text-foreground break-words">
          {provenance.automationNameSnapshot}
        </div>
        <div className="text-[11.5px] leading-snug text-muted-foreground break-words">
          {provenance.automationRunTitleSnapshot}
        </div>
        {availability.status === 'checking' ? (
          <div className="text-[11px] leading-snug text-muted-foreground">
            {t(
              'auto.components.sidebar.WorktreeCardMeta.checkingAutomationAvailability',
              'Checking automation availability...'
            )}
          </div>
        ) : null}
        {availability.status === 'automation-missing' ? (
          <div className="text-[11px] leading-snug text-muted-foreground">
            {t(
              'auto.components.sidebar.WorktreeCardMeta.automationMissing',
              'Automation no longer available.'
            )}
          </div>
        ) : null}
        {availability.status === 'available' && !availability.runAvailable ? (
          <div className="text-[11px] leading-snug text-muted-foreground">
            {t(
              'auto.components.sidebar.WorktreeCardMeta.automationRunMissing',
              'Run history no longer available.'
            )}
          </div>
        ) : null}
        {availability.status === 'unavailable' ? (
          <div className="text-[11px] leading-snug text-muted-foreground">
            {t(
              'auto.components.sidebar.WorktreeCardMeta.automationAvailabilityUnavailable',
              'Automation availability could not be checked.'
            )}
          </div>
        ) : null}
      </WorktreeCardDetailSectionContent>
    </WorktreeCardDetailSection>
  )
}

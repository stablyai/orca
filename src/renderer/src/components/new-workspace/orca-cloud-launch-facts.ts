// What a person should know before starting on Orca Cloud: when the workspace goes to sleep, and how
// many sandbox hours are left. Said in the Orca Cloud row's hover hint and accessible description,
// not as another visible line: the launch surfaces keep their single "Orca Cloud" line.
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { useCloudSleepMinutes } from '@/lib/orca-cloud/cloud-sleep-config'
import { getOrcaCloudHoursLeft, type OrcaCloudRunTargetAccess } from './orca-cloud-run-target-access'

/**
 * "Sleeps after 15 min idle, or 2 min once Orca is closed · 41.5 sandbox hours left". Each part only when
 * known: sleep once the control plane has answered, hours only when they can be spent now.
 */
export function useOrcaCloudLaunchFacts(access: OrcaCloudRunTargetAccess): string | undefined {
  const t = useTranslate()
  const locale = useIntlLocale()
  const sleep = useCloudSleepMinutes()
  const parts: string[] = []
  if (sleep) {
    parts.push(
      sleep.detached !== null && sleep.detached < sleep.idle
        ? t(
            'components.newWorkspace.orcaCloudLaunchFacts.sleepsDetached',
            'Sleeps after {{idle}} min idle, or {{detached}} min once Orca is closed',
            { idle: sleep.idle, detached: sleep.detached }
          )
        : t(
            'components.newWorkspace.orcaCloudLaunchFacts.sleeps',
            'Sleeps after {{idle}} min idle',
            { idle: sleep.idle }
          )
    )
  }
  if (access.state === 'entitled') {
    const count = getOrcaCloudHoursLeft(access.remainingSeconds)
    parts.push(
      t(
        'auto.components.new.workspace.RunTargetCombobox.orcaCloudSandboxHoursLeft',
        '{{hours}} sandbox hours left',
        {
          count,
          hours: new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(count),
          defaultValue_one: '{{hours}} sandbox hour left'
        }
      )
    )
  }
  return parts.length > 0 ? parts.join(' · ') : undefined
}

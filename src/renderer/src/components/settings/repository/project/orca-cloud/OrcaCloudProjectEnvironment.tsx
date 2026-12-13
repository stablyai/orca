// Project › Orca Cloud, for a linked project: its Cloud project's setup (install script, machine size,
// builds). The Cloud project id is the environment id (`env_…`), so this is the editor the standalone
// Settings › Orca Cloud › Cloud environments page had, for this project only.
import { Skeleton } from '@/components/ui/skeleton'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import {
  CloudEnvironmentSection,
  useOrcaCloudEnvironmentsAvailability
} from '../../../../cloud-environment/CloudEnvironmentSection'
import { SettingsGroupHeader } from '../../../section-layout/SettingsGroup'

export function OrcaCloudProjectEnvironment({
  cloudProjectId
}: {
  cloudProjectId: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const configured = useOrcaCloudEnvironmentsAvailability()
  const orgId = useAppStore((s) => s.orcaProfileAuthStatus?.cloud?.activeOrgId ?? null)
  const userId = useAppStore((s) => s.orcaProfileAuthStatus?.cloud?.userId ?? null)
  if (configured === false) {
    return null
  }
  return (
    <div className="space-y-4">
      <SettingsGroupHeader
        className="px-0"
        title={t('settings.project.orcaCloud.environment.title', 'Setup on Orca Cloud')}
        description={t(
          'settings.project.orcaCloud.environment.description',
          'The install script and machine size, built once so every cloud workspace starts with dependencies installed.'
        )}
      />
      {configured === null ? (
        <Skeleton className="h-24 w-full" />
      ) : (
        // Remount per project so one project's draft never shows under another.
        <CloudEnvironmentSection
          key={cloudProjectId}
          orgId={orgId}
          viewerUserId={userId}
          environmentId={cloudProjectId}
        />
      )}
    </div>
  )
}

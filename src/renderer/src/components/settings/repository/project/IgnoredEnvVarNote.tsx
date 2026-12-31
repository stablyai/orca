import { useTranslate } from '@/i18n/use-translate'
import { CLIENT_PLATFORM } from '@/lib/workspace/creation/new-workspace'
import { runtimeHostStatusEntry } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useRuntimeStatusesViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { parseExecutionHostId } from '#shared/execution-host/execution-host'
import { AGENT_OWN_FOLDER_ENV, isProjectEnvIgnored } from '#shared/project/ignored-project-env'
import { lastVerifiedRuntimeStatus } from '#shared/remote-runtime/host-status/runtime-host-status'

export function IgnoredEnvVarNote({
  id,
  projectId,
  name,
  value
}: {
  id: string
  projectId: string
  name: string
  value: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const setups = useAppStoreKey('projectHostSetups')
  const ignored = useRuntimeStatusesViewSelector((statuses) =>
    setups.some((setup) => {
      const host = setup.projectId === projectId ? parseExecutionHostId(setup.hostId) : null
      // SSH workspaces get no project variables.
      const platform =
        host?.kind === 'runtime'
          ? lastVerifiedRuntimeStatus(runtimeHostStatusEntry(statuses, host.environmentId))
              ?.hostPlatform
          : host?.kind === 'local' && CLIENT_PLATFORM
      return platform ? isProjectEnvIgnored(name, value, platform) : false
    })
  )
  return ignored ? (
    <p id={id} className="mt-1 text-xs text-muted-foreground">
      {t('settings.project.env.windowsPathIgnored', 'Linux and macOS ignore this Windows path.')}{' '}
      {AGENT_OWN_FOLDER_ENV.some((entry) => entry === name)
        ? t(
            'settings.project.env.ownFolderInstead',
            'Agents there normally use that computer’s own folder, or the account chosen in Orca.'
          )
        : null}
    </p>
  ) : null
}

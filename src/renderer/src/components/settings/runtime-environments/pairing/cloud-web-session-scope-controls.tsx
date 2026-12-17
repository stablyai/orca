import { useMemo } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import RepoMultiCombobox from '../../../ui/repo-multi-combobox'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { SettingsRow, SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import type { SettingsHostScope } from '../../host-scope/settings-host-scope'
import { useHostSetting } from '../../host-scope/use-host-setting'

type CloudWebSessionScopeControlsProps = {
  hostScope: SettingsHostScope
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  updateFailedMessage: string
}

const NO_REPOS: readonly Repo[] = []

/** This app lists its own and SSH repos; a paired server's rows are stamped `runtime:<id>`. */
function isRepoOnHost(repo: Repo, owner: RuntimeClientTarget): boolean {
  const host = parseExecutionHostId(getRepoExecutionHostId(repo))
  return owner.kind === 'environment'
    ? host?.kind === 'runtime' && host.environmentId === owner.environmentId
    : host?.kind !== 'runtime'
}

/** How a Topo Cloud web session follows this host's desktop and which repos it lists. */
export function CloudWebSessionScopeControls({
  hostScope,
  settings,
  updateSettings,
  updateFailedMessage
}: CloudWebSessionScopeControlsProps): React.JSX.Element {
  const t = useTranslate()
  const hostArgs = {
    owner: hostScope.target,
    available: hostScope.available,
    localSettings: settings,
    updateLocalSettings: updateSettings,
    updateFailedMessage
  }
  const mirrorSettings = useHostSetting({
    ...hostArgs,
    settingKey: 'cloudWebSessionMirrorSettings'
  })
  const mirrorLayout = useHostSetting({ ...hostArgs, settingKey: 'cloudWebSessionMirrorLayout' })
  const repoIds = useHostSetting({ ...hostArgs, settingKey: 'cloudWebSessionRepoIds' })
  const allRepos = useAppStoreKey('repos') ?? NO_REPOS
  const hostRepos = useMemo(
    () => allRepos.filter((repo) => isRepoOnHost(repo, hostScope.target)),
    [allRepos, hostScope.target]
  )
  const selected = useMemo(() => {
    const chosen =
      'value' in repoIds.setting && repoIds.setting.value ? new Set(repoIds.setting.value) : null
    const shown = chosen ? hostRepos.filter((repo) => chosen.has(repo.id)) : []
    // An empty or stale list lists every repo on the host.
    return new Set((shown.length > 0 ? shown : hostRepos).map((repo) => repo.id))
  }, [repoIds.setting, hostRepos])

  const switchRow = (
    control: typeof mirrorSettings,
    label: string,
    description: string
  ): React.JSX.Element | null =>
    control.setting.state === 'unsupported' ? null : (
      <SettingsSwitchRow
        label={label}
        description={description}
        checked={'value' in control.setting && control.setting.value}
        disabled={control.setting.state !== 'ready' || control.readOnly}
        onChange={() => {
          if ('value' in control.setting) {
            void control.update(!control.setting.value)
          }
        }}
      />
    )

  return (
    <>
      {switchRow(
        mirrorSettings,
        t(
          'components.settings.cloudWebSessions.mirrorSettings',
          'Mirror my settings and shortcuts'
        ),
        t(
          'components.settings.cloudWebSessions.mirrorSettingsDescription',
          'Web sessions use the appearance, settings and keyboard shortcuts of the Topo app on this host.'
        )
      )}
      {switchRow(
        mirrorLayout,
        t('components.settings.cloudWebSessions.mirrorLayout', 'Mirror my layout'),
        t(
          'components.settings.cloudWebSessions.mirrorLayoutDescription',
          'Web sessions open with the same layout and sidebar as the Topo app on this host.'
        )
      )}
      {repoIds.setting.state === 'unsupported' || hostRepos.length === 0 ? null : (
        <SettingsRow
          label={t('components.settings.cloudWebSessions.visibleRepos', 'Visible repos')}
          description={t(
            'components.settings.cloudWebSessions.visibleReposDescription',
            'Repos a web session lists. Repos added later show up only while all are selected.'
          )}
          control={
            <div className="w-56">
              <RepoMultiCombobox
                repos={hostRepos}
                selected={selected}
                onChange={(next) => {
                  if (repoIds.setting.state !== 'ready' || repoIds.readOnly) {
                    return
                  }
                  void repoIds.update(next.size >= hostRepos.length ? null : [...next])
                }}
                onSelectAll={() => {
                  if (repoIds.setting.state === 'ready' && !repoIds.readOnly) {
                    void repoIds.update(null)
                  }
                }}
              />
            </div>
          }
        />
      )}
    </>
  )
}

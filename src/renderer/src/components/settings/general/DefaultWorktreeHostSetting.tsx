import { useMemo, useSyncExternalStore } from 'react'
import {
  LOCAL_EXECUTION_HOST_ID,
  canonicalExecutionHostId,
  getExecutionHostLabel,
  isOwnedSshTargetId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { normalizeDefaultWorktreeHostId } from '../../../../../shared/execution-host/default-worktree-host'
import { buildExecutionHostRegistry } from '../../../../../shared/execution-host/execution-host-registry'
import { getHostDisplayLabelOverrides } from '../../../../../shared/execution-host/host-setting-overrides'
import {
  getManagedOrcadSshTargetId,
  isMergedAwayExecutionHost
} from '../../../../../shared/execution-host/managed-orcad-execution-host'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { SshConnectionState } from '../../../../../shared/remote-runtime/ssh/ssh-types'
import type { RuntimeEnvironmentStatus } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import {
  relayedWslHostsSnapshot,
  subscribeRelayedWslHosts
} from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { HostRowIcon } from '@/components/host-picker/host-row-icon'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { recomputeOn } from '@/lib/recompute-on'
import { isEphemeralVmProjectHost } from '@/lib/workspace/creation/project-host-setup-options'
import { translateHostDisplayLabel } from '@/runtime/hosts/display/execution-host-label'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import {
  SettingsSearchableSelect,
  type SettingsSearchableSelectGroup,
  type SettingsSearchableSelectOption
} from '../form-controls/SettingsSearchableSelect'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import {
  getDefaultWorktreeHostSearchEntry,
  hasDefaultWorktreeHostChoice
} from './default-worktree-host-search'
import { GENERAL_SETTING_ANCHORS } from './general-setting-anchors'

const AUTOMATIC_VALUE = '__automatic__'
const EMPTY_REPOS: readonly Repo[] = []
const EMPTY_RUNTIME_STATUS: ReadonlyMap<string, RuntimeEnvironmentStatus> = new Map()

type DefaultWorktreeHostOption = {
  id: ExecutionHostId
  label: string
  kind: 'local' | 'ssh' | 'runtime'
  aliasHostIds?: readonly ExecutionHostId[]
}

/** Narrow scalar selector so GeneralRootSettings stays immune to fleet status/repo churn. */
export function selectHasDefaultWorktreeHostChoice(state: AppState): boolean {
  return hasDefaultWorktreeHostChoice({
    runtimeEnvironments: state.runtimeEnvironments,
    sshTargetLabels: state.sshTargetLabels,
    defaultWorktreeHostId: state.settings?.defaultWorktreeHostId
  })
}

/** Only managed-orcad relay fallback affects which route row is shown; ignore all other SSH status updates. */
function selectRelayManagedSshTargetKey(state: AppState): string {
  const relayTargetIds: string[] = []
  for (const environment of state.runtimeEnvironments) {
    const targetId = getManagedOrcadSshTargetId(environment)
    if (targetId && state.sshConnectionStates.get(targetId)?.managedServer?.kind === 'relay') {
      relayTargetIds.push(targetId)
    }
  }
  if (relayTargetIds.length === 0) {
    return ''
  }
  relayTargetIds.sort()
  return relayTargetIds.join('\0')
}

function useDefaultWorktreeHostOptions(
  hostSettingOverrides: GlobalSettings['hostSettingOverrides'],
  t: Translate
): DefaultWorktreeHostOption[] {
  const sshTargetLabels = useAppStoreKey('sshTargetLabels')
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const relayManagedSshTargetKey = useAppStore(selectRelayManagedSshTargetKey)
  const relayedWslHosts = useSyncExternalStore(
    subscribeRelayedWslHosts,
    relayedWslHostsSnapshot,
    relayedWslHostsSnapshot
  )

  return useMemo(
    () =>
      recomputeOn([relayedWslHosts], () => {
        const relayStates = new Map<string, SshConnectionState>()
        if (relayManagedSshTargetKey) {
          for (const targetId of relayManagedSshTargetKey.split('\0')) {
            relayStates.set(targetId, {
              targetId,
              status: 'disconnected',
              error: null,
              reconnectAttempt: 0,
              managedServer: { kind: 'relay', reason: 'deferred' }
            })
          }
        }
        const hosts = buildExecutionHostRegistry({
          repos: EMPTY_REPOS,
          settings: null,
          hostSource: 'configured-only',
          sshTargetLabels,
          sshConnectionStates: relayStates,
          runtimeEnvironments,
          runtimeStatusByEnvironmentId: EMPTY_RUNTIME_STATUS,
          hostLabelOverrides: getHostDisplayLabelOverrides({ hostSettingOverrides })
        })

        return hosts
          .filter((host) => {
            if (isEphemeralVmProjectHost(host) || isMergedAwayExecutionHost(host)) {
              return false
            }
            const parsed = parseExecutionHostId(host.id)
            return !(parsed?.kind === 'ssh' && isOwnedSshTargetId(parsed.targetId))
          })
          .map((host) => ({
            id: host.id,
            label: translateHostDisplayLabel(host, t),
            kind: host.kind,
            ...(host.aliasHostIds ? { aliasHostIds: host.aliasHostIds } : {})
          }))
          .sort((a, b) => {
            if (a.id === LOCAL_EXECUTION_HOST_ID && b.id !== LOCAL_EXECUTION_HOST_ID) {
              return -1
            }
            if (b.id === LOCAL_EXECUTION_HOST_ID && a.id !== LOCAL_EXECUTION_HOST_ID) {
              return 1
            }
            return a.label.localeCompare(b.label)
          })
      }),
    [
      hostSettingOverrides,
      relayManagedSshTargetKey,
      relayedWslHosts,
      runtimeEnvironments,
      sshTargetLabels,
      t
    ]
  )
}

export function DefaultWorktreeHostSetting({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const hostOptions = useDefaultWorktreeHostOptions(settings.hostSettingOverrides, t)
  const savedHostId = normalizeDefaultWorktreeHostId(settings.defaultWorktreeHostId)
  if (isWebClientLocation() || (hostOptions.length <= 1 && savedHostId === null)) {
    return null
  }

  // Match a managed-server host even if its active route switched between ssh:* and runtime:*, or spelling differs.
  const matchesSavedHost = (candidate: ExecutionHostId): boolean =>
    candidate === savedHostId || canonicalExecutionHostId(candidate) === savedHostId
  const matchedOption = savedHostId
    ? hostOptions.find(
        (host) => matchesSavedHost(host.id) || Boolean(host.aliasHostIds?.some(matchesSavedHost))
      )
    : undefined
  const selectedValue = matchedOption?.id ?? savedHostId ?? AUTOMATIC_VALUE

  const entry = getDefaultWorktreeHostSearchEntry()
  const title = t('settings.general.defaultWorktreeHost.title', 'Default host for new worktrees')
  const description = t(
    'settings.general.defaultWorktreeHost.description',
    'Pre-selected in Run on when creating a worktree, if the project is set up there.'
  )

  const hostSelectOptions: SettingsSearchableSelectOption[] = hostOptions.map((host) => ({
    value: host.id,
    label: host.label,
    icon: <HostRowIcon hostId={host.id} />,
    keywords: [host.id, host.kind, ...(host.aliasHostIds ?? [])]
  }))

  if (savedHostId && !matchedOption) {
    const unavailableLabel = getExecutionHostLabel(savedHostId)
    hostSelectOptions.push({
      value: savedHostId,
      label: t(
        'auto.components.settings.SettingsHostScopePicker.unavailable',
        '{{value0}} (unavailable)',
        { value0: unavailableLabel }
      ),
      keywords: [savedHostId, unavailableLabel],
      disabled: true
    })
  }

  const groups: SettingsSearchableSelectGroup[] = [
    {
      key: 'automatic',
      options: [
        {
          value: AUTOMATIC_VALUE,
          label: t('settings.general.defaultWorktreeHost.automatic', 'Automatic'),
          detail: t(
            'settings.general.defaultWorktreeHost.automaticDetail',
            'Follow active workspace'
          )
        }
      ]
    },
    {
      key: 'hosts',
      separated: true,
      options: hostSelectOptions
    }
  ]

  return (
    <SearchableSetting
      id={GENERAL_SETTING_ANCHORS.defaultWorktreeHost}
      title={title}
      description={description}
      keywords={entry.keywords}
    >
      <SettingsRow
        label={title}
        description={description}
        setting="defaultWorktreeHostId"
        control={
          <SettingsSearchableSelect
            ariaLabel={title}
            value={selectedValue}
            groups={groups}
            searchPlaceholder={t(
              'auto.components.settings.SettingsSearchableSelect.searchHosts',
              'Search hosts…'
            )}
            onValueChange={(next) => {
              const nextHostId =
                next === AUTOMATIC_VALUE ? null : normalizeDefaultWorktreeHostId(next)
              updateSettings({ defaultWorktreeHostId: nextHostId })
            }}
          />
        }
      />
    </SearchableSetting>
  )
}

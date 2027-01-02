import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  AiVaultSearchSettingsSchema,
  resolveAiVaultSearchSettings
} from '#shared/ai-vault/search/ai-vault-search-settings'
import {
  getLocalExecutionHostLabel,
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import { getHostDisplayLabelOverrides } from '#shared/execution-host/host-setting-overrides'
import { Button } from '@/components/ui/button'
import { translateLocalExecutionHostLabel } from '@/runtime/hosts/display/execution-host-label'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { EnableSessionSearchEverywhereButton } from './EnableSessionSearchEverywhereButton'
import { SessionSearchAdvancedSection } from './SessionSearchAdvancedSection'
import { SessionHistoryComputerRow } from './SessionHistoryComputerRow'
import { SessionHistoryServerRow } from './SessionHistoryServerRow'
import { SessionSearchComputerList } from './SessionSearchComputerList'
import {
  sessionSearchComputerRowText,
  sessionSearchSaveErrorMessage
} from './session-search-computer-row-text'
import {
  arrangeSessionSearchServers,
  type SessionSearchComputerEntry,
  type SessionSearchComputerState
} from './session-search-computer-rollup'
import { forgetSessionSearchConsent } from '@/runtime/hosts/connections/session-search-consent'
import { useSessionSearchStatus } from '../../session-search/use-session-search-status'
import { useRuntimeEnvironmentCatalog } from '../runtime-environments/catalog/use-runtime-environment-catalog'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isWslHostRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import { wslHostSessionSearchConnection } from './session-search-wsl-hosts'

export function SessionHistorySettingsPane({
  settings,
  updateSettings
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => Promise<void>
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const policy = resolveAiVaultSearchSettings(settings)
  const isWebClient = isWebClientLocation()
  const closeSettingsPage = appStoreActions.closeSettingsPage
  const showAiVaultSearch = appStoreActions.showAiVaultSearch
  const markFeatureTipsSeen = appStoreActions.markFeatureTipsSeen
  const [saving, setSaving] = useState<'local' | 'everywhere' | null>(null)
  const [saveFailedIds, setSaveFailedIds] = useState<readonly string[]>([])
  const [expanded, setExpanded] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [refresh, setRefresh] = useState(0)
  const [serverStates, setServerStates] = useState<Record<string, SessionSearchComputerState>>({})
  // Order follows only rows that have been on screen, so a collapsed server's answer moves nothing.
  const [orderStates, setOrderStates] = useState<Record<string, SessionSearchComputerState>>({})
  const { environments, detailsByEnvironmentId } = useRuntimeEnvironmentCatalog()
  // The catalog leaves WSL hosts out, but each keeps its own index that only it can turn on (#68299).
  const savedEnvironments = useAppStoreKey('runtimeEnvironments')
  const wslHostStatuses = useAppStoreKey('wslHostStatuses')
  const wslHosts = useMemo(
    () => savedEnvironments.filter(isWslHostRuntimeEnvironment),
    [savedEnvironments]
  )
  const localRead = useSessionSearchStatus({
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    active: policy.enabled && !isWebClient,
    refresh
  })
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const servers = isWebClient ? [] : [...environments, ...wslHosts]
  const renames = getHostDisplayLabelOverrides(settings)
  const localEntry: SessionSearchComputerEntry = {
    id: LOCAL_EXECUTION_HOST_ID,
    name:
      renames.get(LOCAL_EXECUTION_HOST_ID) ??
      translateLocalExecutionHostLabel(getLocalExecutionHostLabel()),
    state: policy.enabled ? 'on' : 'off'
  }
  const serverEntries = servers.map((environment) => ({
    id: environment.id,
    name: renames.get(toRuntimeExecutionHostId(environment.id)) ?? environment.name,
    state: orderStates[environment.id] ?? 'checking',
    environment
  }))
  const arranged = arrangeSessionSearchServers(serverEntries, serverStates, expanded)

  const handleServerState = useCallback(
    (environmentId: string, state: SessionSearchComputerState, collapsed: boolean) => {
      const record = (current: Record<string, SessionSearchComputerState>) =>
        current[environmentId] === state ? current : { ...current, [environmentId]: state }
      setServerStates(record)
      if (!collapsed) {
        setOrderStates(record)
      }
    },
    []
  )

  const markSaveFailed = useCallback((id: string, failed: boolean) => {
    setSaveFailedIds((current) => {
      const others = current.filter((entry) => entry !== id)
      return failed ? [...others, id] : others
    })
  }, [])

  function writePolicy(updates: Partial<typeof policy>): Promise<void> {
    if (updates.enabled !== undefined) {
      // Changing search proves discovery; later disabling it must not re-offer the tip.
      markFeatureTipsSeen(['agent-session-search'])
    }
    return updateSettings({
      aiVaultSearch: AiVaultSearchSettingsSchema.parse({ ...policy, ...updates })
    })
  }

  async function save(updates: Partial<typeof policy>): Promise<void> {
    setSaving('local')
    markSaveFailed(LOCAL_EXECUTION_HOST_ID, false)
    try {
      await writePolicy(updates)
    } catch {
      markSaveFailed(LOCAL_EXECUTION_HOST_ID, true)
    } finally {
      if (mounted.current) {
        setSaving(null)
      }
    }
  }

  function toggleEnabled(): Promise<void> {
    return save({ enabled: !policy.enabled })
  }

  /** Act on current row state without persisting a separate enable-all preference. */
  async function enableOnAllComputers(): Promise<void> {
    setSaving('everywhere')
    setSaveFailedIds([])
    try {
      if (!policy.enabled) {
        try {
          await writePolicy({ enabled: true })
        } catch {
          markSaveFailed(LOCAL_EXECUTION_HOST_ID, true)
        }
      }
      // Handle hosts serially and keep one failure from stopping the rest.
      for (const { id } of arranged.turnOn) {
        try {
          const status = await window.api.aiVault.setSearchEnabled(
            toRuntimeExecutionHostId(id),
            true
          )
          forgetSessionSearchConsent(id)
          handleServerState(id, status.enabled ? 'on' : 'off', true)
        } catch {
          markSaveFailed(id, true)
        }
      }
    } finally {
      if (mounted.current) {
        setSaving(null)
        setRefresh((value) => value + 1)
      }
    }
  }

  /** False when the settings write failed or the pane went away, so the delete is skipped. */
  async function turnSearchOffBeforeDelete(): Promise<boolean> {
    try {
      await writePolicy({ enabled: false })
    } catch {
      if (mounted.current) {
        setError(sessionSearchSaveErrorMessage(t))
      }
      return false
    }
    return mounted.current
  }

  // Disabled search must not display progress from an earlier status response.
  const localText =
    policy.enabled && !isWebClient ? sessionSearchComputerRowText(localRead, t, intlLocale) : {}
  const hiddenFailedNames = arranged.servers
    .slice(arranged.shownCount)
    .filter((entry) => saveFailedIds.includes(entry.id))
    .map((entry) => entry.name)

  return (
    <SettingsGroup
      title={t('sessionHistory.settings.indexComputers', 'Search inside sessions')}
      description={
        isWebClient
          ? t(
              'sessionHistory.settings.webUnsupported',
              'Turn on session search from the Orca desktop app on that computer.'
            )
          : t(
              'sessionHistory.settings.computersConsent',
              'Authenticated paired devices can receive results.'
            )
      }
      action={
        servers.length === 0 ? null : (
          <EnableSessionSearchEverywhereButton
            available={arranged.turnOn.length > 0 || saving === 'everywhere'}
            disabled={saving !== null}
            targetNames={
              arranged.turnsOnHidden
                ? [...(policy.enabled ? [] : [localEntry]), ...arranged.turnOn].map(
                    (entry) => entry.name
                  )
                : null
            }
            onClick={() => void enableOnAllComputers()}
          />
        )
      }
    >
      <SessionSearchComputerList
        local={
          <SessionHistoryComputerRow
            kind="local"
            name={localEntry.name}
            tag={
              servers.length > 0 && renames.has(LOCAL_EXECUTION_HOST_ID)
                ? t('sessionHistory.settings.thisComputer', 'This computer')
                : undefined
            }
            checked={policy.enabled}
            disabled={saving !== null || isWebClient}
            onToggle={() => void toggleEnabled()}
            {...localText}
            {...(saveFailedIds.includes(LOCAL_EXECUTION_HOST_ID)
              ? { status: sessionSearchSaveErrorMessage(t), passing: false }
              : {})}
          />
        }
        shownCount={arranged.shownCount}
        hiddenCount={arranged.hiddenCount}
        expanded={expanded}
        onToggleExpanded={() => setExpanded((value) => !value)}
        hiddenFailure={
          hiddenFailedNames.length === 0
            ? null
            : t(
                'sessionHistory.settings.serverToggleError',
                'Could not change session search on {{host}}. Try again.',
                {
                  host: new Intl.ListFormat(intlLocale, { type: 'conjunction' }).format(
                    hiddenFailedNames
                  )
                }
              )
        }
        servers={arranged.servers.map((entry) => ({
          id: entry.id,
          render: (collapsed) => (
            <SessionHistoryServerRow
              environment={entry.environment}
              name={entry.name}
              details={detailsByEnvironmentId[entry.id]}
              {...(isWslHostRuntimeEnvironment(entry.environment)
                ? { connection: wslHostSessionSearchConnection(wslHostStatuses[entry.id], t) }
                : {})}
              refresh={refresh}
              collapsed={collapsed}
              saveFailed={saveFailedIds.includes(entry.id)}
              onSaveFailed={markSaveFailed}
              onStateChange={handleServerState}
            />
          )
        }))}
      />
      {isWebClient ? null : (
        <SettingsRow
          label={t('sessionHistory.settings.openInSidebar', 'Open in the sidebar')}
          description={t(
            'sessionHistory.settings.openInSidebarCopy',
            'Type what you remember, or ask an agent: “find the session where we fixed the login timeout.”'
          )}
          control={
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                showAiVaultSearch()
                closeSettingsPage()
              }}
            >
              {t('sessionHistory.settings.open', 'Open')}
            </Button>
          }
        />
      )}
      <SessionSearchAdvancedSection
        enabled={policy.enabled}
        disabled={isWebClient}
        turnSearchOff={turnSearchOffBeforeDelete}
        onError={setError}
        onCleared={() => setRefresh((value) => value + 1)}
      />
      {error ? (
        <p role="alert" className="pb-3 text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </SettingsGroup>
  )
}

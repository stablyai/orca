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
import { Label } from '@/components/ui/label'
import { translateLocalExecutionHostLabel } from '@/runtime/hosts/display/execution-host-label'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { SessionSearchAdvancedSection } from './SessionSearchAdvancedSection'
import { SessionHistoryComputerRow } from './SessionHistoryComputerRow'
import { SessionHistoryServerRow } from './SessionHistoryServerRow'
import { SessionSearchComputerList } from './SessionSearchComputerList'
import {
  isTurnOnableSessionSearchState,
  orderSessionSearchServers,
  type SessionSearchComputerEntry,
  type SessionSearchComputerState
} from './session-search-computer-rollup'
import {
  sessionSearchCheckingMessage,
  sessionSearchReadErrorMessage,
  sessionSearchStatusDetails,
  sessionSearchStatusMessage
} from '../../session-search/session-search-status'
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
  const [busy, setBusy] = useState(false)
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
  const orderedServers = orderSessionSearchServers(serverEntries)
  const enableableServers = serverEntries.filter((entry) =>
    isTurnOnableSessionSearchState(serverStates[entry.id] ?? 'checking')
  )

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
    setBusy(true)
    setError(null)
    try {
      await writePolicy(updates)
    } catch {
      if (mounted.current) {
        setError(saveErrorMessage())
      }
    } finally {
      if (mounted.current) {
        setBusy(false)
      }
    }
  }

  function toggleEnabled(): Promise<void> {
    return save({ enabled: !policy.enabled })
  }

  /** Act on current row state without persisting a separate enable-all preference. */
  async function enableOnAllComputers(): Promise<void> {
    setBusy(true)
    setError(null)
    const failed: string[] = []
    try {
      if (!policy.enabled) {
        try {
          await writePolicy({ enabled: true })
        } catch {
          failed.push(localEntry.name)
        }
      }
      // Handle hosts serially and keep one failure from stopping the rest.
      for (const entry of enableableServers) {
        try {
          await window.api.aiVault.setSearchEnabled(toRuntimeExecutionHostId(entry.id), true)
          forgetSessionSearchConsent(entry.id)
        } catch {
          failed.push(entry.name)
        }
      }
      if (failed.length > 0) {
        const names = new Intl.ListFormat(intlLocale, { type: 'conjunction' }).format(failed)
        setError(serverToggleErrorMessage(names))
      }
    } finally {
      if (mounted.current) {
        setBusy(false)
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
        setError(saveErrorMessage())
      }
      return false
    }
    return mounted.current
  }

  // Disabled search must not display progress from an earlier status response.
  const localStatus = policy.enabled ? localRead.status : null
  let localStatusText: string | undefined
  if (policy.enabled) {
    localStatusText = localRead.failed
      ? sessionSearchReadErrorMessage(t)
      : localStatus
        ? sessionSearchStatusMessage(localStatus, t, intlLocale)
        : sessionSearchCheckingMessage(t)
  }

  return (
    <SettingsGroup>
      <div data-settings-row="" className="space-y-1 py-3">
        <Label className="select-text">
          {t('sessionHistory.settings.indexComputers', 'Search inside sessions')}
        </Label>
        <p className="select-text text-xs text-muted-foreground">
          {isWebClient
            ? t(
                'sessionHistory.settings.webUnsupported',
                'Turn on session search from the Orca desktop app on that computer.'
              )
            : t(
                'sessionHistory.settings.computersConsent',
                'Each computer indexes its own agent chats. Authenticated paired devices can receive results.'
              )}
        </p>
      </div>
      {enableableServers.length === 0 ? null : (
        <div className="flex items-center justify-end pt-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => void enableOnAllComputers()}
          >
            {t('sessionHistory.settings.enableOnAll', 'Enable everywhere')}
          </Button>
        </div>
      )}
      <SessionSearchComputerList
        local={
          <SessionHistoryComputerRow
            kind="local"
            name={localEntry.name}
            checked={policy.enabled}
            disabled={busy || isWebClient}
            onToggle={() => void toggleEnabled()}
            {...(isWebClient || localStatusText === undefined
              ? {}
              : { status: localStatusText, details: sessionSearchStatusDetails(localStatus, t) })}
          />
        }
        servers={orderedServers.map((entry) => ({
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
              onError={setError}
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

function saveErrorMessage(): string {
  return translate('sessionHistory.settings.saveError', 'Could not save. Try again.')
}

function serverToggleErrorMessage(host: string): string {
  return translate(
    'sessionHistory.settings.serverToggleError',
    'Could not change session search on {{host}}. Try again.',
    { host }
  )
}

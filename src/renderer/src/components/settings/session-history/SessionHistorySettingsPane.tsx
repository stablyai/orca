import { useCallback, useMemo, useRef, useState } from 'react'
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
import { useMountedRef } from '@/hooks/useMountedRef'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { EnableSessionSearchEverywhereButton } from './EnableSessionSearchEverywhereButton'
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
import { sessionSearchComputerRowText } from '../../session-search/session-search-status'
import { forgetSessionSearchConsent } from '@/runtime/hosts/connections/session-search-consent'
import { useSessionSearchStatus } from '../../session-search/use-session-search-status'
import { useRuntimeEnvironmentCatalog } from '../runtime-environments/catalog/use-runtime-environment-catalog'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isWslHostRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import { wslHostSessionSearchConnection } from './session-search-wsl-hosts'
import { visibleWithOverflow } from '#shared/list-overflow'

// This computer always takes the first of six rows.
const VISIBLE_SERVER_LIMIT = 5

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
  const [saveFailedIds, setSaveFailedIds] = useState<ReadonlySet<string>>(new Set())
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
  const mounted = useMountedRef()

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
  const canTurnOn = (entry: SessionSearchComputerEntry): boolean =>
    isTurnOnableSessionSearchState(serverStates[entry.id] ?? 'checking')
  const enableableServers = orderedServers.filter(canTurnOn)
  const { visible, hiddenCount } = visibleWithOverflow(orderedServers, VISIBLE_SERVER_LIMIT)
  const hiddenServers = expanded ? [] : orderedServers.slice(visible.length)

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

  // Only a computer's newest try may report its failure, whichever settles last.
  const newestTry = useRef(new Map<string, symbol>())
  const startSaveTry = useCallback((...ids: string[]) => {
    const thisTry = Symbol('save try')
    ids.forEach((id) => newestTry.current.set(id, thisTry))
    setSaveFailedIds((current) => {
      const next = new Set(current)
      ids.forEach((id) => next.delete(id))
      return next.size === current.size ? current : next
    })
    return () => {
      const failed = ids.filter((id) => newestTry.current.get(id) === thisTry)
      setSaveFailedIds((current) => new Set([...current, ...failed]))
    }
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
    setBusy(true)
    const reportFailure = startSaveTry(LOCAL_EXECUTION_HOST_ID)
    try {
      await writePolicy(updates)
    } catch {
      reportFailure()
    } finally {
      if (mounted.current) {
        setBusy(false)
      }
    }
  }

  /** Act on current row state without persisting a separate enable-all preference. */
  async function enableOnAllComputers(): Promise<void> {
    setBusy(true)
    startSaveTry(...enableableServers.map((entry) => entry.id))
    const failures: (() => void)[] = []
    try {
      if (!policy.enabled) {
        const reportFailure = startSaveTry(LOCAL_EXECUTION_HOST_ID)
        try {
          await writePolicy({ enabled: true })
        } catch {
          failures.push(reportFailure)
        }
      }
      // Handle hosts serially and keep one failure from stopping the rest.
      for (const entry of enableableServers) {
        const reportFailure = startSaveTry(entry.id)
        try {
          await window.api.aiVault.setSearchEnabled(toRuntimeExecutionHostId(entry.id), true)
          forgetSessionSearchConsent(entry.id)
        } catch {
          failures.push(reportFailure)
        }
      }
      failures.forEach((reportFailure) => reportFailure())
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
  const localText =
    policy.enabled && !isWebClient ? sessionSearchComputerRowText(localRead, t, intlLocale) : {}
  const saveFailureText = (entries: readonly SessionSearchComputerEntry[]): string | null => {
    const names = entries.filter((entry) => saveFailedIds.has(entry.id)).map((entry) => entry.name)
    return names.length === 0
      ? null
      : serverToggleErrorMessage(
          new Intl.ListFormat(intlLocale, { type: 'conjunction' }).format(names)
        )
  }
  const hiddenFailure = saveFailureText(hiddenServers)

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
            available={enableableServers.length > 0}
            disabled={busy}
            targetNames={
              hiddenServers.some(canTurnOn)
                ? [...(policy.enabled ? [] : [localEntry]), ...enableableServers].map(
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
            disabled={busy || isWebClient}
            onToggle={() => void save({ enabled: !policy.enabled })}
            {...localText}
            saveFailed={saveFailedIds.has(LOCAL_EXECUTION_HOST_ID)}
          />
        }
        hiddenCount={hiddenCount}
        expanded={expanded}
        onToggleExpanded={() => setExpanded((value) => !value)}
      >
        {orderedServers.map((entry, index) => (
          <SessionHistoryServerRow
            key={entry.id}
            environment={entry.environment}
            name={entry.name}
            details={detailsByEnvironmentId[entry.id]}
            {...(isWslHostRuntimeEnvironment(entry.environment)
              ? { connection: wslHostSessionSearchConnection(wslHostStatuses[entry.id], t) }
              : {})}
            refresh={refresh}
            collapsed={!expanded && index >= visible.length}
            saveFailed={saveFailedIds.has(entry.id)}
            startSaveTry={startSaveTry}
            onStateChange={handleServerState}
          />
        ))}
      </SessionSearchComputerList>
      {/* Stays mounted: a status region created together with its text can go unread. */}
      <p role="status" className="sr-only">
        {saveFailureText([localEntry, ...orderedServers])}
      </p>
      {hiddenFailure ? (
        <p className="pb-3 text-center text-xs text-muted-foreground [overflow-wrap:anywhere]">
          {hiddenFailure}
        </p>
      ) : null}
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

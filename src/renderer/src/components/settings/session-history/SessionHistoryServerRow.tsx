import { useEffect, useState } from 'react'
import type { PublicKnownRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import {
  getRuntimeServerConnectionState,
  type RuntimeHostDetails
} from '../runtime-environments/catalog/runtime-environment-host-details'
import {
  isConnectedRuntimeHostState,
  type RuntimeHostConnectionState
} from '#shared/remote-runtime/host-status/runtime-host-connection-state'
import { SessionHistoryComputerRow } from './SessionHistoryComputerRow'
import type { SessionSearchComputerState } from './session-search-computer-rollup'
import {
  isHostTooOldError,
  sessionSearchCheckingMessage,
  sessionSearchReadErrorMessage,
  sessionSearchStatusDetails,
  sessionSearchStatusMessage
} from '../../session-search/session-search-status'
import { forgetSessionSearchConsent } from '@/runtime/hosts/connections/session-search-consent'
import { useSessionSearchStatus } from '../../session-search/use-session-search-status'
import { appStoreActions } from '@/store/actions'

export function SessionHistoryServerRow({
  environment,
  name,
  details,
  connection,
  refresh = 0,
  collapsed,
  onError,
  onStateChange
}: {
  environment: PublicKnownRuntimeEnvironment
  name: string
  details: RuntimeHostDetails | undefined
  /** Set for hosts the catalog does not probe (WSL hosts), with the copy for when it is down. */
  connection?: { state: RuntimeHostConnectionState; offlineStatus: string }
  /** Bumped by the pane after it changes this host from outside the row. */
  refresh?: number
  /** Behind "Show more": asked once for "Enable everywhere", never drawn. */
  collapsed: boolean
  onError: (message: string | null) => void
  /** Lets the pane count and order computers it does not itself poll. */
  onStateChange: (
    environmentId: string,
    state: SessionSearchComputerState,
    collapsed: boolean
  ) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const hostId = toRuntimeExecutionHostId(environment.id)
  const mounted = useMountedRef()
  const openSettingsPage = appStoreActions.openSettingsPage
  const openSettingsTarget = appStoreActions.openSettingsTarget
  const [tooOldOnSet, setTooOldOnSet] = useState(false)
  const [busy, setBusy] = useState(false)
  const connectionState = connection?.state ?? getRuntimeServerConnectionState(details)
  const connected = isConnectedRuntimeHostState(connectionState)
  const { status, failed, hostTooOld, adopt } = useSessionSearchStatus({
    executionHostId: hostId,
    active: connected && !tooOldOnSet,
    refresh,
    once: collapsed
  })
  // A status read or a set call can each prove the server predates session search.
  const tooOld = tooOldOnSet || hostTooOld
  const enabled = status?.enabled === true
  const state = resolveServerState({
    tooOld,
    connected,
    checking: connectionState === 'checking',
    enabled,
    answered: Boolean(status)
  })

  useEffect(() => {
    onStateChange(environment.id, state, collapsed)
  }, [collapsed, environment.id, onStateChange, state])

  async function setEnabled(next: boolean): Promise<void> {
    setBusy(true)
    onError(null)
    try {
      adopt(await window.api.aiVault.setSearchEnabled(hostId, next))
      forgetSessionSearchConsent(environment.id)
    } catch (error) {
      if (!mounted.current) {
        return
      }
      if (isHostTooOldError(error)) {
        setTooOldOnSet(true)
        return
      }
      onError(
        t(
          'sessionHistory.settings.serverToggleError',
          'Could not change session search on {{host}}. Try again.',
          { host: name }
        )
      )
    } finally {
      if (mounted.current) {
        setBusy(false)
      }
    }
  }

  function toggle(): Promise<void> {
    return setEnabled(!enabled)
  }

  function openServerSettings(): void {
    openSettingsPage()
    openSettingsTarget({ pane: 'servers', repoId: null, sectionId: environment.id })
  }

  if (collapsed) {
    return null
  }
  const row = {
    kind: 'server' as const,
    name,
    version: details?.runtimeStatus?.appVersion ?? null,
    onToggle: () => void toggle()
  }
  if (tooOld) {
    return (
      <SessionHistoryComputerRow
        {...row}
        dimmed
        checked={false}
        disabled
        status={t('sessionHistory.settings.serverTooOld', 'Needs a newer version of Orca.')}
        action={{
          label: t('sessionHistory.settings.updateServer', 'Update server'),
          onClick: openServerSettings
        }}
      />
    )
  }
  if (!connected) {
    // Checking cannot yet establish that the host is unreachable.
    const checking = connectionState === 'checking'
    return (
      <SessionHistoryComputerRow
        {...row}
        dimmed={!checking}
        checked={enabled}
        disabled
        status={
          checking
            ? sessionSearchCheckingMessage(t)
            : (connection?.offlineStatus ?? t('sessionHistory.settings.serverOffline', 'Offline'))
        }
      />
    )
  }
  let statusText: string | undefined = sessionSearchCheckingMessage(t)
  if (failed) {
    statusText = sessionSearchReadErrorMessage(t)
  } else if (status) {
    statusText = enabled ? sessionSearchStatusMessage(status, t, intlLocale) : undefined
  }
  return (
    <SessionHistoryComputerRow
      {...row}
      checked={enabled}
      disabled={busy}
      {...(statusText === undefined ? {} : { status: statusText })}
      details={sessionSearchStatusDetails(status, t)}
    />
  )
}

function resolveServerState(args: {
  tooOld: boolean
  connected: boolean
  checking: boolean
  enabled: boolean
  answered: boolean
}): SessionSearchComputerState {
  if (args.tooOld) {
    return 'needs-update'
  }
  // An in-flight probe cannot establish that the host is unreachable.
  if (args.checking) {
    return 'checking'
  }
  if (!args.connected) {
    return 'offline'
  }
  if (!args.answered) {
    return 'checking'
  }
  return args.enabled ? 'on' : 'off'
}

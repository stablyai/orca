import { replaceEqualDeep, useQueryClient } from '@tanstack/react-query'
import { useLocalSearchParams, useNavigation } from 'expo-router'
import {
  Activity,
  Edit3,
  Plus,
  PowerOff,
  RefreshCw,
  SquareArrowOutUpRight,
  Trash2
} from 'lucide-react-native'
import { useCallback, useRef, useState } from 'react'
import { ActivityIndicator, Alert } from 'react-native'
import {
  isOneHeldBack,
  needsUpdate,
  type HomeComputer
} from '../../account/computers/account-computers'
import {
  useAccountComputersRefresh,
  useCanRemove,
  useHomeComputers,
  usePhoneComputersState,
  useReadOnFocus,
  useRemoveQuestion
} from '../../account/computers/use-account-computers'
import {
  OrcaUnreachableLine,
  SignedOutLine,
  UpdateNeededLine
} from '../../account/screens/SignedOutLine'
import { StatusDot } from '../../components/feedback/StatusDot'
import { LIST_LEADING_INSET, ListRow } from '../../components/list/ListGroup'
import { ConfirmModal } from '../../components/sheets/ConfirmModal'
import { MachineGlyph } from '../../host-descriptors/MachineGlyph'
import { sortHostsByLastConnected } from '../../host-catalog/host-catalog-selection'
import type { HostCatalogEntry } from '../../host-catalog/host-profile'
import { removeHostAndCloseClient } from '../../host-catalog/host-removal-lifecycle'
import { loadHostCatalog, peekHostCatalog, rereadHostCatalog } from '../../host-catalog/host-store'
import { useHostDisplay } from '../../host-descriptors/use-host-display'
import { useRouteHandoff } from '../../navigation/route-handoff'
import { useAppScreenFocus, useAppScreenFocused } from '../../navigation/use-app-screen-focus'
import { renewComputer } from '../../account/computers/renew-computer'
import { useHoldScreen } from '../../navigation/use-hold-screen'
import { useOpenMobileHostEdit } from '../../host-screen/identity/use-open-mobile-host-edit'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { SettingsEmptyRow, SettingsScreen, SettingsSection } from '../settings-screen-frame'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useRpcClientContext } from '../../transport/connection/client-context'
import {
  classifyConnection,
  verdictLabelBesideName,
  type ConnectionVerdict
} from '../../transport/connection/connection-health'
import { useFollowedComputers } from '../../transport/connection/use-followed-computers'
import { mobileConnectionPathLabel } from '../../transport/connection/mobile-connection-path-label'
import { hostEndpointLabel } from '../../transport/hosts/host-endpoint-label'

function useHostStatus(host: HostCatalogEntry) {
  const t = useMobileTranslation()
  const clients = useRpcClientContext()
  const { id } = host
  const display = useHostDisplay(host)
  // Observe only. Acquiring clients here would dial hosts beyond Home's connection limit.
  const read = useCallback(
    () => ({
      state: clients.getState(id),
      reconnectAttempts: clients.getReconnectAttempt(id),
      lastConnectedAt: clients.getLastConnectedAt(id),
      pendingPath: clients.getPendingPath(id),
      pairingRejected: clients.isPairingRejected(id),
      relayHostReachability: clients.getRelayHostReachability(id),
      path: clients.getActivePath(id)
    }),
    [clients, id]
  )
  const [connection, setConnection] = useState(read)
  useAppScreenFocus(
    useCallback(() => {
      const update = () => {
        const next = read()
        setConnection((previous) => replaceEqualDeep(previous, next))
      }
      update()
      return clients.subscribeHostState(id, update)
    }, [clients, id, read])
  )
  const verdict: ConnectionVerdict =
    host.credentialStatus === 'missing'
      ? { kind: 'auth-failed', label: t('components.hostCard.pairingInvalid', 'Pairing invalid') }
      : host.credentialStatus === 'temporarily-unavailable'
        ? {
            kind: 'warning',
            label: t(
              'components.hostCard.pairingTemporarilyUnavailable',
              'Pairing temporarily unavailable'
            )
          }
        : classifyConnection({ ...connection, endpoint: host.endpoint, hostName: display.title }, t)
  const label = verdictLabelBesideName(verdict, t)
  return {
    display,
    state: connection.state,
    verdict,
    status:
      host.profile && connection.state === 'connected'
        ? [label, mobileConnectionPathLabel(connection.path, t)].join(' · ')
        : label
  }
}

/** On the account, and not one of the phone's hosts until it is opened. */
function UnopenedHostRow({ host, online }: { host: HomeComputer; online: boolean }) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const router = useRouteHandoff()
  const display = useHostDisplay(host)
  const label = online
    ? t('account.computers.online', 'Online')
    : t('agents.sections.offline', 'Offline')
  return (
    <ListRow
      title={display.title}
      emphasis="content"
      titleEllipsis="middle"
      subtitle={label}
      subtitleIcon={
        <StatusDot
          state={online ? 'connected' : 'disconnected'}
          verdict={{ kind: 'normal', label }}
        />
      }
      leading={<MachineGlyph kind={display.machineKind} color={colors.textSecondary} size={20} />}
      navigates
      onPress={() =>
        router.push({ pathname: '/open-computer', params: { key: host.publicKeyB64 } })
      }
    />
  )
}

function HostRow({ host }: { host: HostCatalogEntry }) {
  const colors = useMobileColors()
  const router = useRouteHandoff()
  const { display, status, state, verdict } = useHostStatus(host)
  return (
    <ListRow
      title={display.title}
      emphasis="content"
      titleEllipsis="middle"
      subtitle={status}
      subtitleIcon={<StatusDot state={state} verdict={verdict} />}
      leading={<MachineGlyph kind={display.machineKind} color={colors.textSecondary} size={20} />}
      navigates
      onPress={() => router.push({ pathname: '/host-settings', params: { id: host.id } })}
    />
  )
}

function HostDetails({ host, retry }: { host: HostCatalogEntry; retry: () => void }) {
  const t = useMobileTranslation()
  const router = useRouteHandoff()
  const navigation = useNavigation()
  const colors = useMobileColors()
  const clients = useRpcClientContext()
  const queryClient = useQueryClient()
  const edit = useOpenMobileHostEdit()
  const { display, status, state, verdict } = useHostStatus(host)
  const [confirm, setConfirm] = useRemoveQuestion()
  const [removing, setRemoving] = useState(false)
  const allowExit = useHoldScreen(removing)
  const { id } = host
  const removable = useCanRemove(host)
  const disconnected = state === 'disconnected' || state === 'auth-failed'
  async function remove() {
    if (removing || !removable) {
      return
    }
    setRemoving(true)
    try {
      await removeHostAndCloseClient(id, clients.forgetHostClient, queryClient)
      setRemoving(false)
      allowExit()
      if (navigation.isFocused()) {
        router.back()
      }
    } catch {
      setRemoving(false)
      if (navigation.isFocused()) {
        Alert.alert(
          t('home.screen.removeComputerFailed', 'Couldn’t remove computer'),
          t('home.screen.tryAgain', 'Please try again.')
        )
      }
    }
  }
  return (
    <SettingsScreen
      title={display.title}
      onBack={() => router.back()}
      overlays={
        <ConfirmModal
          visible={confirm !== null}
          title={t('home.screen.removeComputerTitle', 'Remove computer')}
          message={t(
            'home.screen.removeComputerMessage',
            'Remove “{{name}}”? You can pair it again later.',
            { name: display.title }
          )}
          destructive
          confirmLabel={t('common.remove', 'Remove')}
          onConfirm={() => void remove()}
          onCancel={() => setConfirm(null)}
        />
      }
    >
      <SettingsSection first footer={'detail' in verdict ? verdict.detail : undefined}>
        <ListRow
          title={display.machineLine ?? display.descriptorLine ?? hostEndpointLabel(host, t)}
          wrapTitle
          subtitle={status}
          subtitleIcon={<StatusDot state={state} verdict={verdict} />}
        />
        {host.profile ? (
          <ListRow
            title={t('settings.hosts.open', 'Open')}
            leading={<SquareArrowOutUpRight size={18} color={colors.textSecondary} />}
            navigates
            disabled={removing}
            onPress={() => router.push(`/h/${encodeURIComponent(id)}`)}
          />
        ) : null}
        {host.profile ? (
          <ListRow
            title={t('hostScreen.hostListActionSheetActions.editComputer', 'Edit computer')}
            leading={<Edit3 size={18} color={colors.textSecondary} />}
            navigates
            disabled={removing}
            onPress={() => edit(id)}
          />
        ) : null}
      </SettingsSection>
      <SettingsSection separatorInset={LIST_LEADING_INSET}>
        {host.credentialStatus === 'temporarily-unavailable' ? (
          <ListRow title={t('common.retry', 'Retry')} accent disabled={removing} onPress={retry} />
        ) : verdict.kind === 'auth-failed' ? (
          <ListRow
            title={t('components.desktopLinkPairing.repair', 'Pair again')}
            accent
            disabled={removing}
            onPress={() =>
              host.openedBy || host.openedByAccount
                ? renewComputer(router, host)
                : router.push('/pair-scan')
            }
          />
        ) : (
          <ListRow
            title={
              disconnected
                ? t('hostScreen.hostListActionSheetActions.connect', 'Connect')
                : t('hostScreen.hostListActionSheetActions.reconnect', 'Reconnect')
            }
            leading={<RefreshCw size={18} color={colors.accentBlue} />}
            accent
            disabled={removing}
            onPress={() => void clients.forceReconnect?.(id)}
          />
        )}
        {host.profile && !disconnected ? (
          <ListRow
            title={t('hostScreen.hostListActionSheetActions.disconnect', 'Disconnect')}
            leading={<PowerOff size={18} color={colors.textSecondary} />}
            disabled={removing}
            onPress={() => clients.disconnectHostClient(id)}
          />
        ) : null}
        {host.profile ? (
          <ListRow
            title={t(
              'hostScreen.hostListActionSheetActions.networkDiagnostics',
              'Network diagnostics'
            )}
            leading={<Activity size={18} color={colors.textSecondary} />}
            navigates
            disabled={removing}
            onPress={() => router.push({ pathname: '/connection-log', params: { hostId: id } })}
          />
        ) : null}
      </SettingsSection>
      {removable ? (
        <SettingsSection>
          <ListRow
            title={t('host.edit.removeComputer', 'Remove computer')}
            destructive
            leading={
              removing ? <ActivityIndicator /> : <Trash2 size={18} color={colors.statusRed} />
            }
            disabled={removing}
            onPress={() => setConfirm(host)}
          />
        </SettingsSection>
      ) : null}
    </SettingsScreen>
  )
}

const NO_HOSTS: HostCatalogEntry[] = []

export default function HostSettingsScreen() {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const router = useRouteHandoff()
  const { id } = useLocalSearchParams<{ id?: string }>()
  const [stored, setCatalog] = useState(() => peekHostCatalog())
  const computers = useHomeComputers(stored ?? NO_HOSTS)
  const catalog = stored && computers
  const account = usePhoneComputersState()
  useAccountComputersRefresh(useAppScreenFocused() && !id, computers.length === 0)
  const [failed, setFailed] = useState(false)
  const revision = useRef(0)
  const refresh = useCallback(async (read = loadHostCatalog) => {
    const request = ++revision.current
    setFailed(false)
    try {
      const hosts = await read()
      if (request === revision.current) {
        setCatalog((previous) => (previous ? replaceEqualDeep(previous, hosts) : hosts))
      }
    } catch {
      if (request === revision.current) {
        setCatalog(null)
        setFailed(true)
      }
    }
  }, [])
  useReadOnFocus(
    useCallback(() => {
      void refresh()
      return () => {
        revision.current += 1
      }
    }, [refresh])
  )
  useFollowedComputers(id ? [id] : computers.flatMap((item) => (item.unopened ? [] : [item.id])))
  const retry = (): void => void refresh(rereadHostCatalog)
  const host = catalog?.find((item) => item.id === id)
  if (host) {
    return <HostDetails key={host.id} host={host} retry={retry} />
  }
  return (
    <SettingsScreen
      title={t('diagnostics.useTroubleshootDiagnostics.hosts', 'Hosts')}
      onBack={() => router.back()}
    >
      <SettingsSection first separatorInset={LIST_LEADING_INSET}>
        {failed ? (
          <ListRow
            title={t(
              'settings.notificationDisplayTest.loadFailed',
              'Could not load paired desktops.'
            )}
            value={t('common.retry', 'Retry')}
            wrapTitle
            onPress={retry}
          />
        ) : !catalog ? (
          <SettingsEmptyRow>{t('common.loading', 'Loading…')}</SettingsEmptyRow>
        ) : id ? (
          <SettingsEmptyRow>
            {t('host.edit.computerRemoved', 'This computer was removed.')}
          </SettingsEmptyRow>
        ) : catalog.length ? (
          sortHostsByLastConnected(catalog).map((item) =>
            item.unopened ? (
              <UnopenedHostRow key={item.id} host={item} online={item.unopened.online} />
            ) : (
              <HostRow key={item.id} host={item} />
            )
          )
        ) : (
          <SettingsEmptyRow>
            {t('app.terminalSettings.noComputers', 'No computers paired yet.')}
          </SettingsEmptyRow>
        )}
      </SettingsSection>
      {!id ? (
        <SettingsSection>
          <ListRow
            title={t('home.computers.pairComputer', 'Pair a computer')}
            accent
            leading={<Plus size={18} color={colors.accentBlue} />}
            onPress={() => router.push('/pair-scan')}
          />
        </SettingsSection>
      ) : null}
      {!id && catalog ? (
        <>
          {account.problem === 'unreachable' && isOneHeldBack(catalog, account) ? (
            <OrcaUnreachableLine />
          ) : needsUpdate(catalog, account) ? (
            <UpdateNeededLine />
          ) : null}
          <SignedOutLine />
        </>
      ) : null}
    </SettingsScreen>
  )
}

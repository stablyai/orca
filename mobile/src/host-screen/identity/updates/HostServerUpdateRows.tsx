import { useCallback, useRef, useState, type ReactNode } from 'react'
import { ActivityIndicator } from 'react-native'
import { useFocusEffect } from 'expo-router'
import { Check, Server } from 'lucide-react-native'
import type { MobileRelayHost } from '../../../../../src/shared/remote-runtime/relay/mobile-relay-hosts-contract'
import { MOBILE_RELAY_HOSTS_CHANGED_EVENT_RUNTIME_CAPABILITY } from '../../../../../src/shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { MANAGED_SERVER_MOBILE_RUNTIME_CAPABILITY } from '../../../../../src/shared/remote-runtime/protocol/host-runtime-capabilities'
import { REMOTE_SERVER_UPDATE_MOBILE_CAPABILITY } from '../../../../../src/shared/remote-runtime/host-catalog/remote-server-update'
import { ListRow } from '../../../components/list/ListGroup'
import { ConfirmModal } from '../../../components/sheets/ConfirmModal'
import { MobileBotTextButton } from '../../../bots/MobileBotTextButton'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { Translate } from '../../../i18n/mobile-i18n'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { useRpcClientContext } from '../../../transport/connection/client-context'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import {
  relaysToServers,
  scopeRpcClientToExecutionHost
} from '../../../worktree/execution-hosts/execution-host-scoped-rpc-client'
import { useRelayHosts } from '../../../worktree/execution-hosts/relay-hosts-feed'
import {
  forgetManagedServerUpdates,
  readManagedServerUpdate,
  runManagedServerUpdate,
  settleManagedServerUpdate,
  useDueManagedServerUpdateKeys,
  useManagedServerUpdate
} from './host-managed-server-update'
import {
  downloadHostOrcaUpdate,
  forgetHostOrcaUpdates,
  prepareHostOrcaUpdateSheet,
  readHostOrcaUpdate,
  restartHostOrcaUpdate,
  settleHostOrcaUpdate,
  type HostOrcaUpdate
} from './host-orca-update'
import { HostOrcaUpdateSheet } from './HostOrcaUpdateSheet'
import { hostOrcaUpdateKey, hostOrcaUpdateKeyOwnedBy } from './host-orca-update-transport'
import { offeredOrcaVersion } from './host-orca-update-snapshot'
import { useDueHostOrcaUpdateKeys, useHostOrcaUpdate } from './use-host-orca-update'

/** A self-updating server has something to show: an update offered that it can install, or one under way. */
function relayedServerUpdateDue(update: HostOrcaUpdate): boolean {
  const offered = offeredOrcaVersion(update.snapshot)
  return (
    update.entry !== null ||
    (offered !== null &&
      offered !== update.snapshot?.appVersion &&
      update.snapshot?.support.automatic === true)
  )
}

/** The computer forwards a server's `updater.*` to it: one too old to would refuse them. */
const relaysServerUpdates = (client: RpcClient, hostCapabilities: readonly string[]): boolean =>
  relaysToServers(client, hostCapabilities) &&
  hostCapabilities.includes(REMOTE_SERVER_UPDATE_MOBILE_CAPABILITY)

const environmentIdOf = (host: MobileRelayHost): string => host.hostId.slice('runtime:'.length)

/**
 * Reads each listed server's update once per visit, retrying only ones that didn't answer, and drops
 * what the store kept for servers the computer no longer lists.
 */
function useReadServerUpdates(
  hostId: string,
  client: RpcClient | null,
  hostCapabilities: readonly string[],
  hosts: readonly MobileRelayHost[] | null,
  online: boolean
): void {
  const answered = useRef(new Set<string>())
  useFocusEffect(
    useCallback(() => {
      if (!client || !online || !hosts) {
        return
      }
      const listed = new Set(hosts.map((host) => hostOrcaUpdateKey(hostId, host.hostId)))
      const gone = (key: string) =>
        hostOrcaUpdateKeyOwnedBy(key, hostId) && key !== hostId && !listed.has(key)
      forgetHostOrcaUpdates(gone)
      forgetManagedServerUpdates(gone)
      const canManage = hostCapabilities.includes(MANAGED_SERVER_MOBILE_RUNTIME_CAPABILITY)
      const relays = relaysServerUpdates(client, hostCapabilities)
      for (const host of hosts) {
        const key = hostOrcaUpdateKey(hostId, host.hostId)
        if (answered.current.has(key)) {
          continue
        }
        const remember = (ok: boolean) => {
          if (ok) {
            answered.current.add(key)
          }
        }
        if (host.managedOverSsh && canManage) {
          void readManagedServerUpdate(client, key, environmentIdOf(host)).then(remember)
        } else if (!host.managedOverSsh && relays && host.relay === 'ready') {
          void readHostOrcaUpdate(scopeRpcClientToExecutionHost(client, host.hostId), key).then(
            () => remember(true)
          )
        }
      }
    }, [client, hostCapabilities, hostId, hosts, online])
  )
  // Leaving the screen lets the next visit read again, and closes finished results.
  useFocusEffect(
    useCallback(
      () => () => {
        for (const key of answered.current) {
          settleManagedServerUpdate(key)
        }
        answered.current.clear()
      },
      []
    )
  )
}

/** One server's row in Edit computer's Updates group. */
function HostServerUpdateRow(props: {
  host: MobileRelayHost
  updateKey: string
  managed: boolean
  client: RpcClient | null
  online: boolean
  /** The Orca this computer would move an SSH-managed server to: its own. */
  computerVersion: string | null
  onOpenSheet: (key: string, name: string) => void
}) {
  const relayed = useHostOrcaUpdate(props.updateKey)
  const managed = useManagedServerUpdate(props.updateKey)
  return props.managed ? (
    <ManagedServerRow {...props} update={managed} />
  ) : (
    <RelayedServerRow {...props} update={relayed} />
  )
}

function RelayedServerRow(props: {
  host: MobileRelayHost
  updateKey: string
  online: boolean
  update: HostOrcaUpdate
  onOpenSheet: (key: string, name: string) => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const installed = props.update.snapshot?.appVersion ?? ''
  const latest =
    props.update.entry?.targetVersion ?? offeredOrcaVersion(props.update.snapshot) ?? ''
  return (
    <ListRow
      title={props.host.label}
      leading={<Server size={18} color={colors.textPrimary} />}
      subtitle={t('host.updates.versions', '{{installed}} → {{latest}}', { installed, latest })}
      value={t('host.updates.update', 'Update')}
      valueColor={colors.accentBlue}
      disabled={!props.online}
      onPress={() => props.onOpenSheet(props.updateKey, props.host.label)}
    />
  )
}

function ManagedServerRow(props: {
  host: MobileRelayHost
  updateKey: string
  client: RpcClient | null
  online: boolean
  computerVersion: string | null
  update: ReturnType<typeof useManagedServerUpdate>
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const { status, run } = props.update
  const leading = <Server size={18} color={colors.textPrimary} />
  const update = (pastLiveTerminals?: Parameters<typeof runManagedServerUpdate>[3]) => {
    if (props.client) {
      void runManagedServerUpdate(
        props.client,
        props.updateKey,
        environmentIdOf(props.host),
        pastLiveTerminals
      )
    }
  }
  const installed = status?.activeAppVersion ?? status?.activeVersion ?? ''
  // The server's own build id means nothing to a reader; the computer moves it to its own Orca.
  const target = props.computerVersion ?? ''
  return (
    <>
      {run.phase === 'updating' ? (
        <ListRow
          title={props.host.label}
          leading={leading}
          subtitle={t('host.updates.updating', 'Updating…')}
          accessory={<ActivityIndicator size="small" color={colors.textSecondary} />}
        />
      ) : run.phase === 'updated' ? (
        <ListRow
          title={props.host.label}
          leading={leading}
          subtitle={
            target
              ? t('host.updates.updatedTo', 'Updated to {{version}}', { version: target })
              : t('host.updates.updated', 'Updated')
          }
          accessory={<Check size={17} color={colors.textSecondary} strokeWidth={2.2} />}
        />
      ) : run.phase === 'failed' ? (
        <ListRow
          title={props.host.label}
          leading={leading}
          subtitle={run.reason || t('host.updates.updateFailed', 'Update failed')}
          subtitleColor={colors.statusRed}
          subtitleLines={3}
          accessory={
            <MobileBotTextButton
              accent
              label={t('host.updates.tryAgain', 'Try again')}
              disabled={!props.online}
              onPress={() => update()}
            />
          }
        />
      ) : (
        <ListRow
          title={props.host.label}
          leading={leading}
          subtitle={
            target
              ? t('host.updates.versions', '{{installed}} → {{latest}}', {
                  installed,
                  latest: target
                })
              : installed
          }
          value={t('host.updates.update', 'Update')}
          valueColor={colors.accentBlue}
          disabled={!props.online}
          onPress={() => update()}
        />
      )}
      <ConfirmModal
        visible={run.phase === 'confirm'}
        title={t('host.updates.serverUpdateAnyway', 'Update {{server}} anyway?', {
          server: props.host.label
        })}
        message={
          run.phase === 'confirm' ? updateAnywayMessage(t, run.pastLiveTerminals.uncounted) : ''
        }
        confirmLabel={t('host.updates.updateAnyway', 'Update anyway')}
        cancelLabel={t('host.updates.notNow', 'Not now')}
        onConfirm={() => {
          if (run.phase === 'confirm') {
            update(run.pastLiveTerminals)
          }
        }}
        onCancel={() => settleManagedServerUpdate(props.updateKey)}
      />
    </>
  )
}

/** The desktop's own words for what Update anyway keeps, so the two never disagree. */
function updateAnywayMessage(t: Translate, uncounted: true | undefined): string {
  return uncounted
    ? t(
        'host.updates.updateAnywayUncounted',
        'Orca couldn’t count the terminals on this host. The update goes ahead only if no terminal daemon is running there, and any terminals Orca’s server runs itself will end.'
      )
    : t(
        'host.updates.updateAnywayCounted',
        'Terminals are running on this host. They keep running through the update, and their panes reconnect when Orca’s server restarts.'
      )
}

/**
 * The servers this computer reaches that have an Orca update, as rows for the Updates group, and
 * the update sheet a self-updating server opens (the computer's own sheet, through its connection).
 */
export function useHostServerUpdates(props: {
  hostId: string
  client: RpcClient | null
  online: boolean
  hostCapabilities: readonly string[]
  computerVersion: string | null
  showToast: (message: string) => void
}): { rows: ReactNode; anyDue: boolean; sheet: ReactNode } {
  const t = useMobileTranslation()
  const connections = useRpcClientContext()
  const { hostId, client, online, hostCapabilities } = props
  const canManage = hostCapabilities.includes(MANAGED_SERVER_MOBILE_RUNTIME_CAPABILITY)
  // Only a computer that relays to servers and announces its list: an older one would be polled for nothing.
  const listsServers =
    client !== null &&
    (relaysServerUpdates(client, hostCapabilities) || canManage) &&
    hostCapabilities.includes(MOBILE_RELAY_HOSTS_CHANGED_EVENT_RUNTIME_CAPABILITY)
  const hosts = useRelayHosts(listsServers ? client : null, hostCapabilities, 'listed')
  useReadServerUpdates(hostId, listsServers ? client : null, hostCapabilities, hosts, online)
  const listed = hosts ?? []
  const keyOf = (host: MobileRelayHost) => hostOrcaUpdateKey(hostId, host.hostId)
  const managed = (host: MobileRelayHost) => host.managedOverSsh === true && canManage
  const relayedDue = useDueHostOrcaUpdateKeys(
    listed.filter((host) => !managed(host)).map(keyOf),
    relayedServerUpdateDue
  )
  const managedDue = useDueManagedServerUpdateKeys(listed.filter(managed).map(keyOf))
  // ListGroup draws a separator per row, so only servers with something to show get one.
  const due = new Set([...relayedDue.split('\n'), ...managedDue.split('\n')].filter(Boolean))
  const dueHosts = listed.filter((host) => due.has(keyOf(host)))
  const [open, setOpen] = useState<{ key: string; name: string } | null>(null)
  const sheetUpdate = useHostOrcaUpdate(open?.key ?? '')
  const openSheet = (key: string, name: string) => {
    setOpen({ key, name })
    prepareHostOrcaUpdateSheet(connections, key, name)
  }
  const close = () => {
    if (open && sheetUpdate.entry?.phase === 'updated') {
      props.showToast(
        t('host.updates.serverUpdatedTo', '{{server}} updated to {{version}}', {
          server: open.name,
          version: sheetUpdate.entry.currentVersion ?? ''
        })
      )
    }
    if (open) {
      settleHostOrcaUpdate(open.key)
    }
    setOpen(null)
  }
  return {
    anyDue: dueHosts.length > 0,
    rows: dueHosts.map((host) => (
      <HostServerUpdateRow
        key={host.hostId}
        host={host}
        updateKey={keyOf(host)}
        managed={managed(host)}
        client={client}
        online={online}
        computerVersion={props.computerVersion}
        onOpenSheet={openSheet}
      />
    )),
    sheet: (
      <HostOrcaUpdateSheet
        visible={open !== null}
        hostName={open?.name ?? ''}
        update={sheetUpdate}
        online={online}
        onClose={close}
        onDownload={() => open && void downloadHostOrcaUpdate(connections, open.key, open.name)}
        onRestart={() => open && void restartHostOrcaUpdate(connections, open.key)}
      />
    )
  }
}

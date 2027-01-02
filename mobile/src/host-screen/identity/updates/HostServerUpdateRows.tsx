import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { ActivityIndicator } from 'react-native'
import { useFocusEffect } from 'expo-router'
import { Check, Server } from 'lucide-react-native'
import type { MobileRelayHost } from '#shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { OrcadManagedPastLiveTerminals } from '#shared/remote-runtime/orcad-lifecycle/orcad-managed-runtime'
import { MOBILE_RELAY_HOSTS_CHANGED_EVENT_RUNTIME_CAPABILITY } from '#shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { MANAGED_SERVER_MOBILE_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/host-runtime-capabilities'
import { ListRow } from '../../../components/list/ListGroup'
import { ConfirmModal } from '../../../components/sheets/ConfirmModal'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { Translate } from '../../../i18n/mobile-i18n'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import { useRpcClientContext } from '../../../transport/connection/client-context'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { relayHostsFeed, useRelayHosts } from '../../../worktree/execution-hosts/relay-hosts-feed'
import {
  runManagedServerUpdate,
  settleManagedServerUpdate,
  managedServerBehindComputer,
  useDueManagedServerUpdateKeys,
  useManagedServerUpdate
} from './host-managed-server-update'
import { hasReachedAppVersion } from '#shared/app-lifecycle/identity/app-version'
import { isRemoteServerCurrentButOlderThanClient } from '#shared/remote-runtime/host-updates/remote-server-version-skew'
import {
  discardHostOrcaUpdate,
  readHostOrcaUpdateState,
  settleHostOrcaUpdate,
  type HostOrcaUpdate
} from './host-orca-update'
import { hostOrcaUpdateRowValue } from './host-orca-update-row-value'
import { HostOrcaUpdateSheet } from './HostOrcaUpdateSheet'
import { HostServerUpdateFailedRow } from './HostServerUpdateFailedRow'
import { hostOrcaUpdateKey, hostOrcaUpdateTarget } from './host-orca-update-transport'
import { mobileAgentHostKey } from '../../../agents/mobile-agent-host-context'
import { offeredOrcaVersion } from './host-orca-update-snapshot'
import { hostOrcaUpdateSheetActions, openHostOrcaUpdate } from './host-orca-update-run'
import {
  useDueHostOrcaUpdateKeys,
  useHostOrcaUpdate,
  useHostOrcaUpdateWaiting
} from './use-host-orca-update'
import {
  environmentIdOf,
  relaysServerUpdates,
  useReadServerUpdates
} from './use-read-server-updates'
import { triggerError, triggerSelection } from '../../../platform/haptics/haptics'

/** A failed update the server has since reached (updated some other way): only the offer counts. */
function failureReached(update: HostOrcaUpdate): boolean {
  const { entry, snapshot } = update
  return (
    entry?.phase === 'failed' &&
    entry.targetVersion !== null &&
    hasReachedAppVersion(snapshot?.appVersion ?? '', entry.targetVersion)
  )
}

/** A self-updating server has something to show: an update offered that it can install, or one under way. */
function relayedServerUpdateDue(update: HostOrcaUpdate): boolean {
  const offered = offeredOrcaVersion(update.snapshot)
  return (
    (update.entry !== null && !failureReached(update)) ||
    (offered !== null &&
      offered !== update.snapshot?.appVersion &&
      update.snapshot?.support.automatic === true)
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
  /** A newer Orca the computer's own updater offers, if any. */
  computerOffer: string | null
  computerName: string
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
  computerVersion: string | null
  computerName: string
  update: HostOrcaUpdate
  onOpenSheet: (key: string, name: string) => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const waiting = useHostOrcaUpdateWaiting(props.updateKey)
  const installed = props.update.snapshot?.appVersion ?? ''
  const offered = offeredOrcaVersion(props.update.snapshot)
  const latest =
    (failureReached(props.update) ? offered : props.update.entry?.targetVersion) ?? offered ?? ''
  const entry = props.update.entry
  // Until its sheet closes, a finished update reads as done, like the sheet over it.
  if (entry?.phase === 'updated' || entry?.phase === 'current') {
    const reached = entry.currentVersion?.trim() || installed
    if (
      isRemoteServerCurrentButOlderThanClient({
        phase: entry.phase,
        currentVersion: reached || null,
        clientVersion: entry.clientVersion ?? props.computerVersion
      })
    ) {
      const computerName = props.computerName.trim()
      return (
        <ListRow
          title={props.host.label}
          leading={<Server size={18} color={colors.textPrimary} />}
          subtitle={reached}
          subtitleNote={{
            text: computerName
              ? t('host.updates.olderThanHost', 'Older than {{host}}', { host: computerName })
              : t('host.updates.olderThanClient', 'Older than this app'),
            color: colors.textSecondary
          }}
        />
      )
    }
    return (
      <ListRow
        title={props.host.label}
        leading={<Server size={18} color={colors.textPrimary} />}
        subtitle={
          reached
            ? t('host.updates.updatedTo', 'Updated to {{version}}', { version: reached })
            : t('host.updates.updated', 'Updated')
        }
        accessory={<Check size={17} color={colors.textSecondary} strokeWidth={2.2} />}
      />
    )
  }
  return (
    <ListRow
      title={props.host.label}
      leading={<Server size={18} color={colors.textPrimary} />}
      subtitle={t('host.updates.versions', '{{installed}} → {{latest}}', { installed, latest })}
      {...hostOrcaUpdateRowValue(props.update, t, colors, waiting)}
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
  computerOffer: string | null
  computerName: string
  update: ReturnType<typeof useManagedServerUpdate>
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const { status, run } = props.update
  const leading = <Server size={18} color={colors.textPrimary} />
  // The answer can outlast this screen; a refusal buzzes only while it is shown.
  const shownRef = useRef(true)
  useEffect(() => {
    shownRef.current = true
    return () => {
      shownRef.current = false
    }
  }, [])
  const update = (pastLiveTerminals?: OrcadManagedPastLiveTerminals) => {
    const { client, host } = props
    if (client) {
      triggerSelection()
      // Asked when the update ends, from the computer's list as it stands then: a reply lost to the
      // phone's own reconnect waits for that list, as the read itself would.
      const connected = async () =>
        (await relayHostsFeed(client).readAll())?.find((listed) => listed.hostId === host.hostId)
          ?.health === 'available'
      void runManagedServerUpdate(
        client,
        props.updateKey,
        environmentIdOf(host),
        connected,
        pastLiveTerminals
      ).then((refused) => {
        if (refused && shownRef.current) {
          triggerError()
        }
      })
    }
  }
  // The computer moves the server to its own Orca, so the versions read as Orca's; only when those
  // match (a rebuild of the same version) do the server's build ids tell the two apart.
  const appVersions =
    status?.activeAppVersion != null &&
    props.computerVersion !== null &&
    status.activeAppVersion !== props.computerVersion
  const installed = (appVersions ? status?.activeAppVersion : status?.activeVersion) ?? ''
  const target = (appVersions ? props.computerVersion : status?.availableUpdate) ?? ''
  // Once updated the offer is gone, and the server's new build is what it runs.
  const reached = (appVersions ? props.computerVersion : status?.activeVersion) ?? ''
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
            reached
              ? t('host.updates.updatedTo', 'Updated to {{version}}', { version: reached })
              : t('host.updates.updated', 'Updated')
          }
          accessory={<Check size={17} color={colors.textSecondary} strokeWidth={2.2} />}
        />
      ) : run.phase === 'failed' ? (
        <HostServerUpdateFailedRow
          title={props.host.label}
          leading={leading}
          reason={run.reason}
          online={props.online}
          onTryAgain={() => update()}
        />
      ) : run.phase === 'idle' && managedServerBehindComputer(props.update, props.computerOffer) ? (
        // Nothing to deploy yet: the newer Orca comes to the server through the computer's update.
        <ListRow
          title={props.host.label}
          leading={leading}
          subtitle={status?.activeAppVersion ?? ''}
          subtitleNote={{
            text: t('host.updates.updateComputerFirst', 'Update {{computer}} first', {
              computer: props.computerName
            }),
            color: colors.textSecondary
          }}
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
        message={run.phase === 'confirm' ? updateAnywayMessage(t, run.pastLiveTerminals) : ''}
        confirmLabel={t('host.updates.updateAnyway', 'Update anyway')}
        cancelLabel={t('host.updates.notNow', 'Not now')}
        onConfirm={() => {
          if (run.phase === 'confirm' && props.online) {
            update(run.pastLiveTerminals)
          }
        }}
        onCancel={() => settleManagedServerUpdate(props.updateKey)}
      />
    </>
  )
}

/** The desktop's own words for what Update anyway keeps, so the two never disagree. */
function updateAnywayMessage(t: Translate, consent: OrcadManagedPastLiveTerminals): string {
  if (consent.legacyChatHandoff) {
    return t(
      'host.updates.updateAnywayLegacyChats',
      'Current chats and terminals can keep running. This older server could interrupt messages sent during the update. Wait until it finishes to send more.'
    )
  }
  return consent.uncounted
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
  /** A newer Orca the computer's own updater offers, if any. */
  computerOffer: string | null
  computerName: string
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
  // Subscribed only while Edit computer is in front, so a screen pushed over it polls nothing.
  const [focused, setFocused] = useState(false)
  useFocusEffect(
    useCallback(() => {
      setFocused(true)
      return () => setFocused(false)
    }, [])
  )
  const hosts = useRelayHosts(listsServers && focused ? client : null, hostCapabilities, 'listed')
  useReadServerUpdates(hostId, listsServers ? client : null, hostCapabilities, hosts, online)
  const listed = hosts ?? []
  const keyOf = (host: MobileRelayHost) => hostOrcaUpdateKey(hostId, host.hostId)
  const managed = (host: MobileRelayHost) => host.managedOverSsh === true && canManage
  const relayedDue = useDueHostOrcaUpdateKeys(
    listed.filter((host) => !managed(host)).map(keyOf),
    relayedServerUpdateDue
  )
  const managedDue = useDueManagedServerUpdateKeys(
    listed.filter(managed).map(keyOf),
    props.computerOffer
  )
  // ListGroup draws a separator per row, so only servers with something to show get one.
  const due = new Set([...relayedDue.split('\n'), ...managedDue.split('\n')].filter(Boolean))
  const dueHosts = listed.filter((host) => due.has(keyOf(host)))
  const [open, setOpen] = useState<{ key: string; name: string } | null>(null)
  const sheetUpdate = useHostOrcaUpdate(open?.key ?? '')
  const sheetWaiting = useHostOrcaUpdateWaiting(open?.key ?? '')
  const openSheet = (key: string, name: string) => {
    // A failure the server has since moved past would hide the newer offer this row shows.
    if (failureReached(readHostOrcaUpdateState(key))) {
      discardHostOrcaUpdate(key)
    }
    setOpen({ key, name })
    openHostOrcaUpdate(connections, key, name)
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
  const openTarget = open ? hostOrcaUpdateTarget(open.key) : null
  const openHostScope = openTarget
    ? mobileAgentHostKey(openTarget.hostId, openTarget.server)
    : undefined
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
        computerOffer={props.computerOffer}
        computerName={props.computerName}
        onOpenSheet={openSheet}
      />
    )),
    sheet: (
      <HostOrcaUpdateSheet
        visible={open !== null}
        hostId={openHostScope}
        hostName={open?.name ?? ''}
        update={sheetUpdate}
        online={online}
        clientVersion={props.computerVersion}
        clientName={props.computerName}
        onClose={close}
        waiting={sheetWaiting}
        {...hostOrcaUpdateSheetActions(connections, open?.key ?? '', open?.name ?? '')}
      />
    )
  }
}

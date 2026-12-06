import { createContext, useCallback, useContext, useEffect, useMemo } from 'react'
import { toastHostName } from './toast-host-name'
import { AccessibilityInfo, Platform } from 'react-native'
import { InsideBottomDrawerContext } from '../components/bottom-drawer/bottom-drawer-modal-host-scope'
import { TransientToast } from '../components/feedback/TransientToast'
import { useGlobalSearchParams } from 'expo-router'
import { useRouteHandoff } from '../navigation/route-handoff'
import { firstParam } from '../navigation/route-param-reader'
import { CircleArrowUp } from 'lucide-react-native'
import type { MobileStateAction } from '../components/feedback/MobileStateView'
import { useOptionalHostProtocolGates } from '../components/host-connection/host-protocol-gates-context'
import { ListRow } from '../components/list/ListGroup'
import { useHostProfile } from '../host-catalog/use-host-profile'
import { useHostDisplay } from '../host-descriptors/use-host-display'
import { canUpdateOrcaFromPhone } from '../host-descriptors/host-orca-update-support'
import { MANAGED_SERVER_MOBILE_RUNTIME_CAPABILITY } from '../../../src/shared/remote-runtime/protocol/host-runtime-capabilities'
import { REMOTE_SERVER_UPDATE_MOBILE_CAPABILITY } from '../../../src/shared/remote-runtime/host-catalog/remote-server-update'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { EmptyState } from '../ui/components/EmptyState'
import { View } from '../ui/primitives'
import { useUiColors } from '../ui/theme/use-ui-colors'
import { WorkspaceServerContext } from '../worktree/execution-hosts/workspace-server-context'

export type HostUpdateNoticeTarget = {
  /** "Update Orca on <name>": the computer, or the server a workspace runs on. */
  name: string
  /** Opens the update sheet, or Edit computer's steps; null for a server the computer updates. */
  action: { label: string; onPress: () => void } | null
}

/** Set by a screen acting on a server its computer reaches outside a workspace route, e.g. Automations. */
export const HostUpdateServerContext = createContext<string | undefined>(undefined)

/**
 * Who a "needs a newer Orca" refusal names and what its one action does. Inside a server
 * workspace it names that server, which its computer updates, so there is no phone action.
 */
export function useHostUpdateNoticeTarget(
  hostIdProp?: string,
  options: { computer?: boolean; hostName?: string } = {}
): HostUpdateNoticeTarget {
  const t = useMobileTranslation()
  // Screens under /h/[hostId] name their computer from the route.
  const routeHostId = firstParam(useGlobalSearchParams<{ hostId?: string | string[] }>().hostId)
  const hostId = hostIdProp ?? routeHostId
  // In a host-served page Edit computer is native, so the page hands the route to the shell.
  const router = useRouteHandoff()
  const server = useContext(WorkspaceServerContext)
  const namedServer = useContext(HostUpdateServerContext)
  const inNativeSheet = useContext(InsideBottomDrawerContext) && Platform.OS !== 'web'
  // The gates in context are the route computer's; another computer's are unknown here.
  const routeGates = useOptionalHostProtocolGates()
  const gates = hostIdProp === undefined || hostIdProp === routeHostId ? routeGates : null
  // A caller that already shows the computer's name passes it, so no catalog read repeats it.
  const profileName = useHostDisplay(useHostProfile(options.hostName ? '' : hostId)).title
  const computerName = options.hostName ?? profileName
  const onServer = server !== undefined && options.computer !== true
  // Inside a server workspace the route's gates are the server's; the computer's own are kept aside.
  const computerGates = server ? (server.desktopGates ?? null) : gates
  const phoneUpdates = computerGates
    ? canUpdateOrcaFromPhone(computerGates.hostCapabilities, computerGates.hostUpdateSupport)
    : false
  const open = useCallback(() => {
    // Edit computer opens the sheet only when the computer takes the update from a phone.
    router.push(`/h/${encodeURIComponent(hostId)}/edit?update=orca`)
  }, [router, hostId])
  const openServers = useCallback(() => {
    router.push(`/h/${encodeURIComponent(hostId)}/edit`)
  }, [router, hostId])
  if (namedServer !== undefined && options.computer !== true) {
    return { name: namedServer, action: null }
  }
  if (onServer) {
    // Edit computer lists a server it can update: one the computer deployed over SSH, or one that
    // updates itself through the computer.
    const desktopCapabilities = computerGates?.hostCapabilities ?? []
    const updatesServers = server.managedOverSsh
      ? desktopCapabilities.includes(MANAGED_SERVER_MOBILE_RUNTIME_CAPABILITY)
      : desktopCapabilities.includes(REMOTE_SERVER_UPDATE_MOBILE_CAPABILITY) &&
        gates !== null &&
        canUpdateOrcaFromPhone(gates.hostCapabilities, gates.hostUpdateSupport)
    return {
      name: server.name ?? computerName,
      action:
        updatesServers && !inNativeSheet
          ? { label: t('host.updateNotice.howToUpdate', 'How to update'), onPress: openServers }
          : null
    }
  }
  // A native sheet would stay over Edit computer and closing it loses its draft, so it only names the computer.
  if (inNativeSheet) {
    return { name: computerName, action: null }
  }
  return {
    name: computerName,
    action: {
      label: phoneUpdates
        ? t('host.updateNotice.update', 'Update')
        : t('host.updateNotice.howToUpdate', 'How to update'),
      onPress: open
    }
  }
}

/** The one notice for a feature this computer's Orca is too old for: a whole screen, or a row. */
export function HostUpdateNotice(props: {
  /** Defaults to the computer the route is under. */
  hostId?: string
  /** The feature in a few words, e.g. "Source control needs a newer version." */
  feature: string
  variant: 'screen' | 'row'
  /** Names the paired computer even inside a server workspace, e.g. when it relays the feature. */
  computer?: boolean
  /** The computer's name when the screen already has it. */
  hostName?: string
  /** A screen's own second action beside Update, e.g. Check again once the computer is updated, or Back. */
  recheck?: { label: string; onPress: () => void } | null
  /** The phone can't talk to this computer's Orca at all (its connection is refused), so Edit
   *  computer can't open either: this action shows in place of Update. */
  unreachable?: MobileStateAction
  /** A server the computer reaches and updates, outside a server workspace: named, with no phone action. */
  serverName?: string
  bottomInset?: number
}) {
  const t = useMobileTranslation()
  // A named server needs no profile read, so its name stands in for the computer's.
  const knownName = props.serverName ?? props.hostName
  const routeTarget = useHostUpdateNoticeTarget(props.hostId, {
    ...(props.computer ? { computer: true } : {}),
    ...(knownName ? { hostName: knownName } : {})
  })
  const colors = useUiColors()
  const target = props.serverName ? { name: props.serverName, action: null } : routeTarget
  const title = t('host.updateNotice.title', 'Update Orca on {{host}}', { host: target.name })
  const primary = props.unreachable ?? target.action
  if (props.variant === 'row') {
    // The old row: its title wraps, which Paper's one-line ListRow can't.
    return (
      <ListRow
        title={title}
        wrapTitle
        subtitle={props.feature}
        leading={<CircleArrowUp size={20} color={colors.brandText} strokeWidth={1.5} />}
        {...(target.action ? { navigates: true, onPress: target.action.onPress } : {})}
      />
    )
  }
  return (
    // Keeps the state centred above a floating bottom bar.
    <View className="flex-1" style={{ paddingBottom: props.bottomInset ?? 0 }}>
      <EmptyState
        icon={CircleArrowUp}
        title={title}
        body={props.feature}
        action={primary ?? props.recheck ?? undefined}
        link={primary ? (props.recheck ?? undefined) : undefined}
      />
    </View>
  )
}

/** The toast line for a one-off refusal (delete a workspace, accept a certificate), with its action. */
export function useHostUpdateToast(
  hostId?: string,
  /** A server the computer reaches, refused on its own behalf: named, and its computer updates it. */
  serverName?: string
): {
  message: string
  action: HostUpdateNoticeTarget['action']
} {
  const t = useMobileTranslation()
  const target = useHostUpdateNoticeTarget(hostId, serverName ? { hostName: serverName } : {})
  const message = t('host.updateNotice.toast', 'Needs a newer Orca on {{host}}', {
    host: toastHostName(serverName ?? target.name)
  })
  const label = serverName ? undefined : target.action?.label
  const onPress = serverName ? undefined : target.action?.onPress
  // One object while nothing changed, so a callback holding this toast isn't rebuilt every render.
  return useMemo(
    () => ({ message, action: label && onPress ? { label, onPress } : null }),
    [message, label, onPress]
  )
}

// As long as an action toast stays elsewhere on the phone.
const HOST_UPDATE_TOAST_MS = 5_000

/** A one-off refusal (delete a workspace, accept a certificate) as a toast with Update, not a dialog. */
export function HostUpdateToast(props: {
  visible: boolean
  onDismiss: () => void
  bottomInset: number
  hostId?: string
  serverName?: string
}) {
  // Mounted on screens that rarely refuse; nothing is read until a refusal shows it.
  return props.visible ? (
    <VisibleHostUpdateToast
      onDismiss={props.onDismiss}
      bottomInset={props.bottomInset}
      {...(props.hostId ? { hostId: props.hostId } : {})}
      {...(props.serverName ? { serverName: props.serverName } : {})}
    />
  ) : null
}

function VisibleHostUpdateToast(props: {
  onDismiss: () => void
  bottomInset: number
  hostId?: string
  serverName?: string
}) {
  const { message, action } = useHostUpdateToast(props.hostId, props.serverName)
  const { onDismiss } = props
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(message)
    const timer = setTimeout(onDismiss, HOST_UPDATE_TOAST_MS)
    return () => clearTimeout(timer)
  }, [onDismiss, message])
  return (
    <TransientToast
      message={message}
      action={
        action
          ? {
              label: action.label,
              onPress: () => {
                onDismiss()
                action.onPress()
              }
            }
          : null
      }
      bottomInset={props.bottomInset}
    />
  )
}

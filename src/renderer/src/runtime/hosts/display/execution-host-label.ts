import {
  ALL_EXECUTION_HOSTS_SCOPE,
  LOCAL_EXECUTION_HOST_ID,
  getExecutionHostLabel,
  getLocalExecutionHostLabel,
  type ExecutionHostScope
} from '../../../../../shared/execution-host/execution-host'
import {
  RELAYED_WSL_HOST_DETAIL,
  formatRelayedWslHostDetail,
  formatRelayedWslHostLabel,
  relayedWslHostOf
} from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

export function translateLocalExecutionHostLabel(
  label: string = getLocalExecutionHostLabel(),
  t: Translate = translate
): string {
  if (label === 'Local Windows') {
    return t('auto.components.sidebar.hostSection.localWindows', 'Local Windows')
  }
  if (label === 'Local Mac') {
    return t('auto.components.sidebar.hostSection.localMac', 'Local Mac')
  }
  if (label === 'Local Linux') {
    return t('auto.components.sidebar.hostSection.localLinux', 'Local Linux')
  }
  if (label === 'This computer') {
    return t('auto.components.sidebar.hostSection.thisComputer', 'This computer')
  }
  return label
}

/** Map shared English host labels (Local *, All hosts) at display time. */
export function translateExecutionHostLabel(label: string, t: Translate = translate): string {
  if (label === 'All hosts') {
    return t('auto.components.sidebar.sidebarHostOptions.3e102f111c', 'All hosts')
  }
  return translateLocalExecutionHostLabel(label, t)
}

export function translateHostDisplayLabel(
  host: {
    id?: string | null
    hostId?: string | null
    label: string
    isDefaultLocalLabel?: boolean
  },
  t: Translate = translate
): string {
  if (host.isDefaultLocalLabel) {
    return translateExecutionHostLabel(host.label, t)
  }
  const relayed = relayedWslHostOf(host.id ?? host.hostId)
  if (relayed && !relayed.pairedServer) {
    const prefix = `${relayed.distro} on `
    if (host.label.startsWith(prefix)) {
      const machine = host.label.slice(prefix.length)
      if (machine) {
        return formatRelayedWslHostLabel(relayed.distro, machine, t)
      }
    }
  }
  return host.label
}

export function translateExecutionHostDetail(detail: string, t: Translate = translate): string {
  if (detail === 'Host') {
    return t('auto.components.sidebar.hostSection.host', 'Host')
  }
  if (detail === 'This computer') {
    return t('auto.components.sidebar.hostSection.thisComputer', 'This computer')
  }
  if (detail === RELAYED_WSL_HOST_DETAIL) {
    return formatRelayedWslHostDetail(t)
  }
  return detail
}

export function getTranslatedExecutionHostLabel(
  id: ExecutionHostScope | null | undefined,
  t: Translate = translate
): string {
  const label = getExecutionHostLabel(id)
  return id === LOCAL_EXECUTION_HOST_ID || id === ALL_EXECUTION_HOSTS_SCOPE
    ? translateExecutionHostLabel(label, t)
    : label
}

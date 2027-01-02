import type { PortForwardEntry } from '#shared/remote-runtime/ssh/ssh-types'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import type { Translate } from '@/i18n/use-translate'

/** What the fields of the port-forward form hold, as typed. */
export type PortForwardFormValues = {
  remotePort: string
  localPort: string
  remoteHost: string
  label: string
}

export type PortForwardFormError = { field: 'remote' | 'local' | 'form'; message: string }

// Remap privileged ports to avoid EACCES when binding locally without root.
function safeLocalPort(remotePort: number): number {
  return remotePort < 1024 ? remotePort + 10000 : remotePort
}

export function parsePort(value: string): number | null {
  const number = Number(value)
  return /^\d+$/.test(value.trim()) && number > 0 && number <= 65535 ? number : null
}

export function valuesOfPortForward(entry: PortForwardEntry): PortForwardFormValues {
  return {
    remotePort: entry.remotePort.toString(),
    localPort: entry.localPort.toString(),
    remoteHost: entry.remoteHost,
    label: entry.label ?? ''
  }
}

export function valuesForNewPortForward(defaults: {
  remotePort?: number
  remoteHost?: string
  label?: string
}): PortForwardFormValues {
  return {
    remotePort: defaults.remotePort?.toString() ?? '',
    localPort: defaults.remotePort == null ? '' : safeLocalPort(defaults.remotePort).toString(),
    remoteHost: defaults.remoteHost ?? 'localhost',
    label: defaults.label ?? ''
  }
}

/** The local port follows the remote one until the user gives it a number of its own; then null. */
export function localPortAfterRemoteEdit(
  before: Pick<PortForwardFormValues, 'remotePort' | 'localPort'>,
  remotePort: string
): string | null {
  const previousRemote = parsePort(before.remotePort)
  const local = parsePort(before.localPort)
  const follows =
    !before.localPort ||
    (previousRemote !== null &&
      (local === previousRemote || local === safeLocalPort(previousRemote)))
  if (!follows) {
    return null
  }
  const next = parsePort(remotePort)
  return next === null ? '' : safeLocalPort(next).toString()
}

/** Says what went wrong and, when another local port would help, points at that field. */
export function portForwardFailure(
  error: unknown,
  localPort: number,
  t: Translate
): PortForwardFormError {
  const message = readIpcErrorDetail(error) ?? String(error)
  if (message.includes('EADDRINUSE') || message.includes('already in use')) {
    return {
      field: 'local',
      message: t(
        'auto.components.right.sidebar.PortsPanel.localPortInUse',
        'Port {{port}} is already in use. Choose a different local port.',
        { port: localPort }
      )
    }
  }
  if (message.includes('EACCES') || message.includes('permission denied')) {
    return {
      field: 'local',
      message: t(
        'auto.components.right.sidebar.PortsPanel.localPortRequiresPrivileges',
        'Port {{port}} requires elevated privileges. Use a local port \u2265 1024.',
        { port: localPort }
      )
    }
  }
  return { field: 'form', message }
}

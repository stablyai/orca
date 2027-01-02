import type { SshConfigHostResolution, SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { isRemoteCliControlAllowed } from '#shared/remote-runtime/ssh/ssh-remote-cli-control'
import { isSharedWithPairedClients } from '#shared/remote-runtime/ssh/ssh-paired-client-sharing'
import { withoutPastedWindowsPathWrapping } from '#shared/file-access/typed-wsl-host-path'

export type EditingTarget = {
  label: string
  configHost: string
  /** HostName the picked SSH config alias resolved to; unset when no alias was picked. */
  configHostname?: string
  host: string
  port: string
  username: string
  identityFile: string
  gssapiAuthentication: boolean
  proxyCommand: string
  jumpHost: string
  systemSshConnectionReuse: boolean
  systemSshProxyConnectionReuse: boolean
  allowRemoteCliControl: boolean
  relayToPairedClients: boolean
  reconnectOnLaunch: boolean
}

export const EMPTY_FORM: EditingTarget = {
  label: '',
  configHost: '',
  host: '',
  port: '22',
  username: '',
  identityFile: '',
  gssapiAuthentication: false,
  proxyCommand: '',
  jumpHost: '',
  systemSshConnectionReuse: true,
  systemSshProxyConnectionReuse: false,
  allowRemoteCliControl: true,
  relayToPairedClients: true,
  reconnectOnLaunch: true
}

export function getEditingTargetForSshTarget(target: SshTarget): EditingTarget {
  // Clear implicit host aliases so editing Host cannot retain stale resolution.
  const configHost = target.configHost && target.configHost !== target.host ? target.configHost : ''
  return {
    label: target.label,
    configHost,
    host: target.host,
    port: String(target.port),
    username: target.username,
    identityFile: target.identityFile ?? '',
    gssapiAuthentication: target.gssapiAuthentication === true,
    proxyCommand: target.proxyCommand ?? '',
    jumpHost: target.jumpHost ?? '',
    systemSshConnectionReuse: target.systemSshConnectionReuse !== false,
    systemSshProxyConnectionReuse: target.systemSshProxyConnectionReuse === true,
    allowRemoteCliControl: isRemoteCliControlAllowed(target),
    relayToPairedClients: isSharedWithPairedClients(target),
    reconnectOnLaunch: target.reconnectOnLaunch !== false
  }
}

export function getEditingTargetFromSshConfigHost(host: SshConfigHostResolution): EditingTarget {
  const configHost = host.alias !== host.hostname ? host.alias : ''
  return {
    ...EMPTY_FORM,
    label: host.alias,
    configHost,
    configHostname: host.hostname,
    // Absent HostName must retain the alias so OpenSSH resolves config User/Port/Identity.
    host: host.hostname,
    port: String(host.port),
    username: host.username,
    // Why: no scalar override lets connection-time ssh -G retain every IdentityFile.
    identityFile: '',
    gssapiAuthentication: host.gssapiAuthentication === true,
    proxyCommand: host.proxyCommand ?? '',
    jumpHost: host.jumpHost ?? ''
  }
}

type ParsedSshHostInput = {
  host: string
  username?: string
  port?: number
  invalidPort?: boolean
}

export function getSshCommandBody(input: string): string | undefined {
  return /^\s*(?:\$\s+)?ssh\s+(\S.*)$/s.exec(input)?.[1]
}

export function parseSshHostInput(rawInput: string): ParsedSshHostInput | null {
  const input = rawInput.trim()
  if (!input) {
    return null
  }

  if (/^ssh:\/\//i.test(input)) {
    return parseSshUrl(input)
  }

  const atIndex = input.lastIndexOf('@')
  const username = atIndex > 0 ? input.slice(0, atIndex).trim() : undefined
  const hostPort = atIndex > 0 ? input.slice(atIndex + 1).trim() : input
  const parsed = parseHostAndOptionalPort(hostPort)
  // Why: a whole ssh command is no address, but a bad port in it must still block saving.
  if (!parsed.host || (!parsed.invalidPort && getSshCommandBody(input) !== undefined)) {
    return null
  }

  return {
    host: parsed.host,
    username,
    port: parsed.port,
    invalidPort: parsed.invalidPort
  }
}

export function applyParsedSshHostInput(draft: EditingTarget): EditingTarget {
  const parsed = parseSshHostInput(draft.host)
  // Retain invalid host:port text for correction after save validation.
  if (!parsed || parsed.invalidPort) {
    return draft
  }

  return {
    ...draft,
    host: parsed.host,
    username: draft.username.trim() || parsed.username || '',
    port:
      parsed.port !== undefined && isDefaultPortDraft(draft.port) ? String(parsed.port) : draft.port
  }
}

type SshTargetDraftConnectionFields = {
  host: string
  configHost: string
  username: string
  port: number
}

export function getSshTargetDraftConnectionFields(
  draft: EditingTarget
): SshTargetDraftConnectionFields {
  const parsed = parseSshHostInput(draft.host)
  const host = parsed?.host ?? draft.host.trim()
  const configHost = draft.configHost.trim() || host
  const username = draft.username.trim() || parsed?.username || ''
  const parsedPort = parsePort(draft.port.trim()) ?? Number.NaN
  const port =
    parsed?.invalidPort === true
      ? Number.NaN
      : parsed?.port !== undefined && isDefaultPortDraft(draft.port)
        ? parsed.port
        : parsedPort

  return {
    host,
    configHost,
    username,
    port
  }
}

/** Explorer's "Copy as path" adds quotes that ssh would read as part of the file name. */
export function getSshTargetDraftIdentityFile(draft: EditingTarget): string | undefined {
  return withoutPastedWindowsPathWrapping(draft.identityFile).trim() || undefined
}

/** Without an alias, a non-default port is the only thing telling hosts on one gateway apart. */
export function getDefaultSshTargetLabel({
  host,
  configHost,
  username,
  port
}: SshTargetDraftConnectionFields): string {
  if (configHost !== host) {
    return username ? `${username}@${host}` : configHost
  }
  const endpoint = port === 22 ? host : `${host.includes(':') ? `[${host}]` : host}:${port}`
  return username ? `${username}@${endpoint}` : endpoint
}

export function hasAdvancedConnectionValues(form: EditingTarget): boolean {
  return (
    form.proxyCommand.trim().length > 0 ||
    form.jumpHost.trim().length > 0 ||
    !form.systemSshConnectionReuse ||
    !form.allowRemoteCliControl ||
    !form.relayToPairedClients ||
    !form.reconnectOnLaunch
  )
}

export function isSshTargetFormDirty(current: EditingTarget, baseline: EditingTarget): boolean {
  return (
    current.label !== baseline.label ||
    current.allowRemoteCliControl !== baseline.allowRemoteCliControl ||
    current.relayToPairedClients !== baseline.relayToPairedClients ||
    current.reconnectOnLaunch !== baseline.reconnectOnLaunch ||
    isSshTargetConnectionDirty(current, baseline)
  )
}

export function isSshTargetConnectionDirty(
  current: EditingTarget,
  baseline: EditingTarget
): boolean {
  return (
    current.configHost !== baseline.configHost ||
    current.host !== baseline.host ||
    current.port !== baseline.port ||
    current.username !== baseline.username ||
    current.identityFile !== baseline.identityFile ||
    current.gssapiAuthentication !== baseline.gssapiAuthentication ||
    current.proxyCommand !== baseline.proxyCommand ||
    current.jumpHost !== baseline.jumpHost ||
    current.systemSshConnectionReuse !== baseline.systemSshConnectionReuse ||
    current.systemSshProxyConnectionReuse !== baseline.systemSshProxyConnectionReuse
  )
}

function parseSshUrl(input: string): ParsedSshHostInput | null {
  try {
    const url = new URL(input)
    if (url.protocol !== 'ssh:' || !url.hostname) {
      return null
    }
    // URL retains IPv6 brackets; ssh2 and DNS need bare addresses.
    const host = url.hostname.replace(/^\[|\]$/g, '')
    const port = url.port ? parsePort(url.port) : undefined
    if (url.port && port === undefined) {
      return {
        host,
        username: decodeSshUrlUsername(url.username),
        invalidPort: true
      }
    }
    return {
      host,
      username: decodeSshUrlUsername(url.username),
      port
    }
  } catch {
    return parseSshUrlWithInvalidPort(input)
  }
}

function parseSshUrlWithInvalidPort(input: string): ParsedSshHostInput | null {
  const match = input.match(/^ssh:\/\/(?:([^@/?#]*)@)?(\[[^\]]+\]|[^:/?#]+):([^/?#]*)(?:[/?#]|$)/i)
  if (!match) {
    return null
  }

  const rawHost = match[2]
  const host = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost
  const port = parsePort(match[3])
  if (port !== undefined) {
    return null
  }

  return {
    host,
    username: decodeSshUrlUsername(match[1] ?? ''),
    invalidPort: true
  }
}

function decodeSshUrlUsername(value: string): string | undefined {
  if (!value) {
    return undefined
  }
  try {
    return decodeURIComponent(value)
  } catch {
    // Malformed pasted usernames must remain editable rather than throwing during parsing.
    return value
  }
}

function parseHostAndOptionalPort(input: string): {
  host: string
  port?: number
  invalidPort?: boolean
} {
  if (input.startsWith('[')) {
    const closeIndex = input.indexOf(']')
    if (closeIndex > 1) {
      const host = input.slice(1, closeIndex)
      const suffix = input.slice(closeIndex + 1)
      if (suffix.startsWith(':')) {
        const port = parsePort(suffix.slice(1))
        return port === undefined ? { host, invalidPort: true } : { host, port }
      }
      return { host }
    }
  }

  const firstColon = input.indexOf(':')
  if (firstColon !== -1 && firstColon === input.lastIndexOf(':')) {
    const host = input.slice(0, firstColon)
    const port = parsePort(input.slice(firstColon + 1))
    if (host) {
      return port === undefined ? { host, invalidPort: true } : { host, port }
    }
  }

  return { host: input }
}

export function parsePort(value: string): number | undefined {
  if (!/^\d+$/.test(value)) {
    return undefined
  }
  const port = Number(value)
  return isValidPort(port) ? port : undefined
}

function isValidPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535
}

function isDefaultPortDraft(value: string): boolean {
  const trimmed = value.trim()
  return trimmed === '' || trimmed === '22'
}

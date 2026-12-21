import { isIPv6 } from 'node:net'
import { posix } from 'node:path'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import { isOpenSshConfigBackedTarget } from '../system-transport/system-ssh-args'

type WincSshUrlResult =
  | { ok: true; url: string }
  | { ok: false; reason: 'ssh-target-invalid' | 'remote-editor-unsupported' }
  | { ok: false; reason: 'ssh-alias-required'; host: string; port: number }

// Winc rejects targets over 200 bytes because the target becomes a virtual path segment.
const MAX_WINC_TARGET_BYTES = 200
const NAMED_HOST = /^[a-z0-9._][a-z0-9._-]*$/i
const WINC_ALIAS = /^[a-z0-9._@][a-z0-9._@-]*$/i
const IPV6_ZONE = /^[a-z0-9._-]+$/i

function hasSettingsOutsideWincUrl(target: SshTarget): boolean {
  return Boolean(
    target.identityFile ||
    target.identityFileNone ||
    target.identityAgent ||
    target.identitiesOnly ||
    target.gssapiAuthentication ||
    target.jumpHost ||
    target.proxyCommand
  )
}

function formatWincHost(rawHost: string): string | null {
  const host = rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost
  if (!host.includes(':')) {
    return NAMED_HOST.test(host) ? host : null
  }
  const zoneAt = host.indexOf('%')
  const address = zoneAt === -1 ? host : host.slice(0, zoneAt)
  const zone = zoneAt === -1 ? null : host.slice(zoneAt + 1)
  if (
    !isIPv6(address) ||
    (zone !== null && (!zone || zone.includes('%') || !IPV6_ZONE.test(zone)))
  ) {
    return null
  }
  // Winc decodes %25 before parsing the target, so the zone delimiter must be escaped in the URL.
  return `[${address}${zone ? `%25${zone}` : ''}]`
}

// Winc splits positions and URL delimiters before decoding, so encode everything else.
function encodeWincRemotePath(path: string): string {
  let encoded = ''
  for (const byte of Buffer.from(path, 'utf8')) {
    const unreserved =
      (byte >= 0x41 && byte <= 0x5a) ||
      (byte >= 0x61 && byte <= 0x7a) ||
      (byte >= 0x30 && byte <= 0x39) ||
      byte === 0x2d ||
      byte === 0x2e ||
      byte === 0x5f ||
      byte === 0x7e
    encoded +=
      unreserved || byte === 0x2f
        ? String.fromCharCode(byte)
        : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`
  }
  return encoded
}

/** Builds `ssh://[user@]host[:port]/path`; Winc validates config aliases and passes the target to `ssh`. */
export function resolveWincSshUrl(target: SshTarget, remotePath: string): WincSshUrlResult {
  if (!posix.isAbsolute(remotePath)) {
    return { ok: false, reason: 'remote-editor-unsupported' }
  }
  if (isOpenSshConfigBackedTarget(target)) {
    const alias = (target.configHost ?? '').trim()
    if (
      !alias ||
      Buffer.byteLength(alias, 'utf8') > MAX_WINC_TARGET_BYTES ||
      !WINC_ALIAS.test(alias)
    ) {
      return { ok: false, reason: 'ssh-target-invalid' }
    }
    return { ok: true, url: `ssh://${alias}${encodeWincRemotePath(remotePath)}` }
  }
  const host = target.host.trim()
  const username = target.username.trim()
  if (
    !Number.isInteger(target.port) ||
    target.port < 1 ||
    target.port > 65_535 ||
    (username !== '' && !NAMED_HOST.test(username))
  ) {
    return { ok: false, reason: 'ssh-target-invalid' }
  }
  const formattedHost = formatWincHost(host)
  if (!formattedHost) {
    return { ok: false, reason: 'ssh-target-invalid' }
  }
  // The URL cannot carry Orca-only connection settings, keys, agents, or proxy/jump config.
  if (hasSettingsOutsideWincUrl(target)) {
    return { ok: false, reason: 'ssh-alias-required', host, port: target.port }
  }
  const authorityTarget = `${username ? `${username}@` : ''}${formattedHost}:${target.port}`
  if (Buffer.byteLength(authorityTarget, 'utf8') > MAX_WINC_TARGET_BYTES) {
    return { ok: false, reason: 'ssh-alias-required', host, port: target.port }
  }
  return { ok: true, url: `ssh://${authorityTarget}${encodeWincRemotePath(remotePath)}` }
}

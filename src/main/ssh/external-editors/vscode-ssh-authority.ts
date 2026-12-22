import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import { resolveWithSshG } from '../config/ssh-g-config-resolution'
import { isOpenSshConfigBackedTarget } from '../system-transport/system-ssh-args'
import { meaningfulSshAlias, sshRouteKey } from '../targets/ssh-target-identity'
import { resolvedRouteProxy, type SshConfigResolver } from '../targets/ssh-target-route-resolution'

type VsCodeSshAuthorityResult =
  | { ok: true; authority: string }
  | { ok: false; reason: 'ssh-target-invalid' }
  | { ok: false; reason: 'ssh-alias-required'; host: string; port: number }

export function isValidAuthorityPart(value: string, allowEmpty = false): boolean {
  return (
    (allowEmpty || value.trim().length > 0) &&
    !Array.from(value).some((character) => {
      const codePoint = character.codePointAt(0) ?? 0
      return codePoint <= 0x1f || codePoint === 0x7f
    })
  )
}

export async function resolveVsCodeSshAuthority(
  target: SshTarget,
  resolveConfig: SshConfigResolver = resolveWithSshG
): Promise<VsCodeSshAuthorityResult> {
  if (isOpenSshConfigBackedTarget(target)) {
    const configHost = target.configHost ?? ''
    return isValidAuthorityPart(configHost)
      ? { ok: true, authority: configHost.trim() }
      : { ok: false, reason: 'ssh-target-invalid' }
  }

  const host = target.host.trim()
  const username = target.username.trim()
  if (
    !isValidAuthorityPart(target.host) ||
    !isValidAuthorityPart(target.username, true) ||
    !Number.isInteger(target.port) ||
    target.port < 1 ||
    target.port > 65_535
  ) {
    return { ok: false, reason: 'ssh-target-invalid' }
  }
  if (target.port !== 22) {
    const configHost = await configHostRoutingToTarget(target, resolveConfig)
    return configHost
      ? { ok: true, authority: configHost }
      : { ok: false, reason: 'ssh-alias-required', host, port: target.port }
  }
  return { ok: true, authority: username ? `${username}@${host}` : host }
}

/** The authority carries no port, so a manual target's Host is used only when ssh routes it to the saved endpoint. */
async function configHostRoutingToTarget(
  target: SshTarget,
  resolveConfig: SshConfigResolver
): Promise<string | null> {
  const configHost = target.configHost?.trim() ?? ''
  if (
    target.source !== 'manual' ||
    !meaningfulSshAlias(target) ||
    !isValidAuthorityPart(configHost)
  ) {
    return null
  }
  const resolved = await resolveConfig(configHost).catch(() => null)
  const resolvedProxy = resolved ? resolvedRouteProxy(resolved) : null
  const savedProxy = resolvedRouteProxy({
    proxyCommand: target.proxyCommand,
    proxyJump: target.jumpHost
  })
  if (!resolved || resolvedProxy === null || savedProxy === null) {
    return null
  }
  const saved = sshRouteKey({
    alias: configHost,
    host: target.host,
    port: target.port,
    username: target.username,
    proxy: savedProxy
  })
  const viaConfig = sshRouteKey({
    alias: configHost,
    host: resolved.hostname,
    port: resolved.port,
    username: resolved.user ?? '',
    proxy: resolvedProxy
  })
  return saved && saved === viaConfig ? configHost : null
}

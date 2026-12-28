import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { isOpenSshConfigBackedTarget } from '../system-transport/system-ssh-args'
import { meaningfulSshAlias } from '../targets/ssh-target-identity'
import {
  checkDirectAuthorityRoute,
  configHostReachesTarget
} from '../targets/ssh-target-route-resolution'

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
  target: SshTarget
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
  const authority = username ? `${username}@${host}` : host
  const hasAlias = Boolean(meaningfulSshAlias(target))
  const needsRouteCheck =
    target.port !== 22 ||
    Boolean(target.portPinned) ||
    Boolean(target.jumpHost || target.proxyCommand) ||
    hasAlias
  if (!needsRouteCheck) {
    return { ok: true, authority }
  }

  let requiredPort = target.port
  if (target.port === 22) {
    const directRoute = await checkDirectAuthorityRoute(target, authority)
    if (directRoute.matches) {
      return { ok: true, authority }
    }
    requiredPort = directRoute.effectivePort
  }

  // The authority can't carry a port or proxy, so only a Host that reaches this same machine can stand in.
  const configHost = target.configHost ?? ''
  if (hasAlias && isValidAuthorityPart(configHost) && (await configHostReachesTarget(target))) {
    return { ok: true, authority: configHost.trim() }
  }
  return { ok: false, reason: 'ssh-alias-required', host, port: requiredPort }
}

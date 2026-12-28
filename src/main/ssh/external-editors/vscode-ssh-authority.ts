import type { SshTarget } from '#shared/remote-runtime/ssh/ssh-types'
import { runSshG } from '../config/ssh-g-config-resolution'
import { isOpenSshConfigBackedTarget } from '../system-transport/system-ssh-args'
import { meaningfulSshAlias } from '../targets/ssh-target-identity'
import { destinationReachingTarget } from '../targets/ssh-target-route-resolution'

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

async function configChangesPort(authority: string): Promise<boolean> {
  const resolved = await runSshG(['-G', '--', authority])
  return resolved !== null && resolved.port !== 22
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
  if (meaningfulSshAlias(target) && isValidAuthorityPart(target.configHost ?? '')) {
    // The authority can't carry a port or proxy; the alias can, but may also force other keys.
    const destination = await destinationReachingTarget(
      target,
      target.port === 22 ? authority : undefined
    )
    if (destination) {
      return { ok: true, authority: destination.trim() }
    }
  }
  if (target.port !== 22 || (target.portPinned && (await configChangesPort(authority)))) {
    return { ok: false, reason: 'ssh-alias-required', host, port: target.port }
  }
  return { ok: true, authority }
}

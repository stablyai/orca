/** Memoize session host facts for SSH state and connect telemetry without extra probes; keys are local target ids. */
import type { NodeRuntimeTarget } from '../../../shared/node-runtime/node-runtime-pin'
import type { RemoteHostPlatform, WindowsShellEvidence } from './ssh-remote-platform'

export type SshHostPlatformFacts = {
  os: RemoteHostPlatform['os']
  arch: RemoteHostPlatform['arch']
  libc: 'glibc' | 'musl' | 'none' | 'unknown'
  windowsShellEvidence?: WindowsShellEvidence
}

const known = new Map<string, SshHostPlatformFacts>()
const endpointEdits = new Map<string, number>()

function sshHostLibc(
  os: RemoteHostPlatform['os'],
  target: NodeRuntimeTarget | null
): SshHostPlatformFacts['libc'] {
  if (os !== 'linux') {
    return 'none'
  }
  if (!target) {
    return 'unknown'
  }
  return target.endsWith('-musl') ? 'musl' : 'glibc'
}

export function clearSshHostPlatformWindowsShellEvidence(targetId: string): void {
  const prev = known.get(targetId)
  if (prev?.windowsShellEvidence) {
    known.set(targetId, { os: prev.os, arch: prev.arch, libc: prev.libc })
  }
}

/** Take before probing; an endpoint edit during the probe makes its answer stale. */
export function sshHostPlatformProbeTicket(targetId: string): number {
  return endpointEdits.get(targetId) ?? 0
}

export function forgetSshHostPlatformForEndpointEdit(targetId: string): void {
  endpointEdits.set(targetId, sshHostPlatformProbeTicket(targetId) + 1)
  forgetSshHostPlatform(targetId)
}

export function rememberSshHostPlatform(
  targetId: string,
  host: RemoteHostPlatform,
  target: NodeRuntimeTarget | null,
  ticket: number
): void {
  if (ticket !== sshHostPlatformProbeTicket(targetId)) {
    return
  }
  const libc = sshHostLibc(host.os, target)
  const previous = known.get(targetId)
  const prevShell = previous?.os === 'win32' ? previous.windowsShellEvidence : undefined
  const shell =
    host.os === 'win32' ? (host.windowsShellEvidence ?? prevShell ?? 'unknown') : undefined
  // A libc probe that did not run must not erase one that did.
  known.set(targetId, {
    os: host.os,
    arch: host.arch,
    libc: libc === 'unknown' && previous ? previous.libc : libc,
    ...(shell ? { windowsShellEvidence: shell } : {})
  })
}

export function knownSshHostPlatform(targetId: string): SshHostPlatformFacts | null {
  return known.get(targetId) ?? null
}

export function forgetSshHostPlatform(targetId: string): void {
  known.delete(targetId)
}

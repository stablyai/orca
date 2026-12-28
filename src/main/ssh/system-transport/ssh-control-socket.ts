import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync } from 'node:fs'
import { access, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join as pathJoin } from 'node:path'
import { runProcess } from '@orca/process-host'
import type { SshTarget } from '../../../shared/remote-runtime/ssh/ssh-types'
import type { SshResolvedConfig } from '../config/ssh-g-config-resolution'
import type { SystemSshHostKeyPolicy } from '../host-keys/system-ssh-host-key-pin'
import { findSystemSshAsync } from './system-ssh-binary'

export type SystemSshResolvedConfig = Pick<
  SshResolvedConfig,
  | 'hostname'
  | 'hostKeyAlias'
  | 'canonicalizeHostname'
  | 'port'
  | 'user'
  | 'identityFile'
  | 'identityAgent'
  | 'supportsSecurityKeyProvider'
  | 'identitiesOnly'
  | 'forwardAgent'
  | 'forwardAgentSocket'
  | 'proxyCommand'
  | 'proxyJump'
  | 'proxyUseFdpass'
  | 'controlMaster'
  | 'controlPath'
  | 'controlPersist'
>

const OPENSSH_CONTROL_SOCKET_SUFFIX_BUDGET = 18
const UNIX_SOCKET_PATH_LIMIT = process.platform === 'darwin' ? 104 : 108
const CONTROL_SOCKET_PATH_MAX_LENGTH = UNIX_SOCKET_PATH_LIMIT - OPENSSH_CONTROL_SOCKET_SUFFIX_BUDGET
const CONTROL_MASTER_STOP_TIMEOUT_MS = 5_000

export function getControlSocketPath(
  target: SshTarget,
  resolvedConfig?: SystemSshResolvedConfig | null,
  gssapiOnly = false,
  hostKeyPolicy?: SystemSshHostKeyPolicy
): string | null {
  if (process.platform === 'win32') {
    return null
  }
  const uid = process.getuid?.()
  if (uid === undefined) {
    return null
  }

  const dir = findControlSocketDirectory(uid)
  if (!dir) {
    return null
  }

  // Include persisted and freshly resolved config so route edits cannot reuse a live stale ControlPersist master.
  const key = JSON.stringify({
    target: {
      id: target.id,
      configHost: target.configHost || '',
      host: target.host || '',
      port: target.port || 22,
      portPinned: target.portPinned,
      user: target.username || '',
      proxyCommand: target.proxyCommand || '',
      jumpHost: target.jumpHost || '',
      identityFile: target.identityFile || '',
      identityFiles: target.identityFiles,
      identityFileNone: target.identityFileNone || false,
      identityAgent: target.identityAgent || '',
      identitiesOnly: target.identitiesOnly || false
    },
    resolved: normalizeResolvedConfig(resolvedConfig),
    // Kerberos-only auth must not reuse a key-authenticated master.
    gssapiOnly,
    // A master opened without the pin never checked it.
    hostKeyPolicy
  })
  const hash = createHash('sha256').update(key).digest('hex').slice(0, 16)
  const socketPath = pathJoin(dir, hash)
  return socketPath.length <= CONTROL_SOCKET_PATH_MAX_LENGTH ? socketPath : null
}

export function controlSocketExists(socketPath: string): Promise<boolean> {
  return access(socketPath).then(
    () => true,
    () => false
  )
}

/** Stops the old master first, because a master deletes this path on exit even if a new login owns it by then. */
export async function releaseControlSocketPath(
  socketPath: string,
  sshPath: string | null,
  isCurrent: () => boolean
): Promise<void> {
  const program = (await controlSocketExists(socketPath))
    ? (sshPath ?? (await findSystemSshAsync()))
    : null
  if (program && isCurrent()) {
    await runProcess({
      program,
      // ssh expands `%` tokens in -S.
      args: [
        '-F',
        '/dev/null',
        '-S',
        socketPath.replaceAll('%', '%%'),
        '-O',
        'stop',
        '--',
        'orca-control-master-stop'
      ],
      timeoutMs: CONTROL_MASTER_STOP_TIMEOUT_MS
    }).catch(() => null)
  }
  if (isCurrent()) {
    await rm(socketPath, { force: true }).catch(() => {})
  }
}

function findControlSocketDirectory(uid: number): string | null {
  const candidates = getControlSocketDirectoryCandidates(uid)
  for (const dir of candidates) {
    if (ensurePrivateDirectory(dir, uid)) {
      return dir
    }
  }
  return null
}

function getControlSocketDirectoryCandidates(uid: number): string[] {
  const candidates: string[] = []
  const xdgRuntimeDir = process.env.XDG_RUNTIME_DIR
  if (xdgRuntimeDir && isAbsolute(xdgRuntimeDir)) {
    candidates.push(pathJoin(xdgRuntimeDir, 'orca-ssh'))
  }
  candidates.push(pathJoin(tmpdir(), `orca-ssh-${uid}`))
  return candidates
}

function ensurePrivateDirectory(dir: string, uid: number): boolean {
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    // Existing mkdir mode is ignored; lstat plus owner/perms checks prevent symlink swaps and cross-user mux access.
    const st = lstatSync(dir)
    return st.isDirectory() && st.uid === uid && (st.mode & 0o77) === 0
  } catch {
    return false
  }
}

function normalizeResolvedConfig(
  resolvedConfig: SystemSshResolvedConfig | null | undefined
): Record<string, unknown> | null {
  if (!resolvedConfig) {
    return null
  }
  return {
    hostname: resolvedConfig.hostname || '',
    hostKeyAlias: resolvedConfig.hostKeyAlias,
    canonicalizeHostname: resolvedConfig.canonicalizeHostname,
    port: resolvedConfig.port || 22,
    user: resolvedConfig.user || '',
    identityFile: resolvedConfig.identityFile ?? [],
    identityAgent: resolvedConfig.identityAgent || '',
    identitiesOnly: resolvedConfig.identitiesOnly || false,
    forwardAgent: resolvedConfig.forwardAgent || false,
    forwardAgentSocket: resolvedConfig.forwardAgentSocket || '',
    proxyCommand: resolvedConfig.proxyCommand || '',
    proxyJump: resolvedConfig.proxyJump || '',
    proxyUseFdpass: resolvedConfig.proxyUseFdpass || false,
    controlMaster: resolvedConfig.controlMaster || 'no',
    controlPath: resolvedConfig.controlPath || '',
    controlPersist: resolvedConfig.controlPersist || 'no'
  }
}

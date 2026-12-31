import { runProcess, spawnProcess } from '@orca/process-host'
import { randomBytes } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { waitForTargetProcessExit } from '../launch/daemon-process-exit-probe'
import { removeChromiumDisabledSessionBus } from '../../pty/shell-startup/chromium-session-bus-env'
import {
  DAEMON_SCOPE_UNIT_PREFIX,
  cgroupPathFromProc,
  scopeUnitFromCgroupPath
} from './daemon-cgroup-scope'
import { systemctlEnv } from './daemon-scope-death-watch'
import { isProcessDeadOrZombie } from './process-dead-or-zombie'

export const TERMINAL_HOST_SCOPE_UNIT_PREFIX = 'orca-terminal-host-'
export const TERMINAL_HOST_OWNER_FILE_NAME = 'pty-host-v2.owner'
// Two TimeoutStopSec=5s phases (the host's terminal slice, then the host scope) plus headroom.
const ORPHANED_HOST_STOP_TIMEOUT_MS = 12_000

export const terminalHostScopeUnitName = (id: string): string =>
  `${TERMINAL_HOST_SCOPE_UNIT_PREFIX}${id.replace(/[^A-Za-z0-9:_.-]/g, '-')}.scope`

export const terminalHostOwnerFilePath = (runtimeDir: string): string =>
  join(runtimeDir, TERMINAL_HOST_OWNER_FILE_NAME)

export function buildTerminalHostScopeLaunchSpec(
  program: string,
  args: string[],
  id: string,
  env: NodeJS.ProcessEnv
): { program: string; args: string[]; env: NodeJS.ProcessEnv } {
  const scopeEnv = { ...env }
  removeChromiumDisabledSessionBus(scopeEnv)
  return {
    program: 'systemd-run',
    args: [
      '--user',
      '--scope',
      `--unit=${terminalHostScopeUnitName(id)}`,
      '--property=TimeoutStopSec=5s',
      '--property=TasksMax=infinity',
      '--collect',
      '--quiet',
      '--',
      program,
      ...args
    ],
    env: scopeEnv
  }
}

export const isDaemonScopeUnit = (unit: string | null): boolean =>
  unit?.startsWith(DAEMON_SCOPE_UNIT_PREFIX) === true && unit.endsWith('.scope')

export const isTerminalHostScopeUnit = (unit: string | null): boolean =>
  unit?.startsWith(TERMINAL_HOST_SCOPE_UNIT_PREFIX) === true && unit.endsWith('.scope')

const isValidOwnerToken = (token: string | null): boolean =>
  isDaemonScopeUnit(token) || (token !== null && /^daemon-[A-Za-z0-9._-]+$/.test(token))

const isValidHostToken = (token: string | null): boolean =>
  isTerminalHostScopeUnit(token) || (token !== null && /^pid:[1-9]\d*$/.test(token))

function isTransientWindowsRenameError(error: unknown): boolean {
  if (process.platform !== 'win32' || !error || typeof error !== 'object' || !('code' in error)) {
    return false
  }
  return error.code === 'EPERM' || error.code === 'EBUSY' || error.code === 'EACCES'
}

export async function readProcessCgroup(pid: number, procRoot = '/proc'): Promise<string | null> {
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    return null
  }
  try {
    return await readFile(join(procRoot, String(pid), 'cgroup'), 'utf8')
  } catch {
    return null
  }
}

export async function readProcessScopeUnit(
  pid: number,
  procRoot = '/proc'
): Promise<string | null> {
  const cgroup = await readProcessCgroup(pid, procRoot)
  const path = cgroup === null ? null : cgroupPathFromProc(cgroup)
  return path ? scopeUnitFromCgroupPath(path) : null
}

export async function readTerminalHostOwnerFile(
  ownerFilePath: string
): Promise<{ ownerScope: string; hostScope: string } | null> {
  try {
    const raw = (await readFile(ownerFilePath, 'utf8')).trim()
    const [ownerScope, hostScope] = raw.split(/\s+/)
    if (!isValidOwnerToken(ownerScope ?? null) || !isValidHostToken(hostScope ?? null)) {
      return null
    }
    return { ownerScope, hostScope }
  } catch {
    return null
  }
}

export async function writeTerminalHostOwnerFile(
  ownerFilePath: string,
  ownerScope: string,
  hostScope: string
): Promise<void> {
  if (!isValidOwnerToken(ownerScope) || !isValidHostToken(hostScope)) {
    return
  }
  const tmpPath = `${ownerFilePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  try {
    await writeFile(tmpPath, `${ownerScope} ${hostScope}\n`, { mode: 0o600 })
    for (let attempt = 0; ; attempt += 1) {
      try {
        await rename(tmpPath, ownerFilePath)
        return
      } catch (error) {
        if (attempt >= 4 || !isTransientWindowsRenameError(error)) {
          throw error
        }
        await new Promise((r) => setTimeout(r, 25 * (attempt + 1)))
      }
    }
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => {})
    throw error
  }
}

export async function unlinkTerminalHostOwnerIfOwned(
  ownerFilePath: string,
  ownerScope: string
): Promise<void> {
  const current = await readTerminalHostOwnerFile(ownerFilePath)
  if (current?.ownerScope === ownerScope) {
    await rm(ownerFilePath, { force: true }).catch(() => {})
  }
}

function stopScopeNonBlocking(
  hostScope: string,
  log: (event: string, details?: Record<string, unknown>) => void
): void {
  try {
    const child = spawnProcess({
      program: 'systemctl',
      args: ['--user', '--no-block', 'stop', hostScope],
      env: systemctlEnv(),
      detached: true,
      stdio: 'ignore'
    })
    child.on('error', (error) =>
      log('terminal-host-scope-stop-error', { hostScope, message: error.message })
    )
    child.unref()
  } catch (error) {
    log('terminal-host-scope-stop-error', { hostScope, message: String(error) })
  }
}

async function stopDeadTerminalHostScope(
  host: { pid: number; scope: string },
  log: (event: string, details?: Record<string, unknown>) => void
): Promise<void> {
  let dead = await isProcessDeadOrZombie(host.pid)
  if (!dead) {
    await new Promise((r) => setTimeout(r, 50))
    dead = await isProcessDeadOrZombie(host.pid)
  }
  if (dead) {
    stopScopeNonBlocking(host.scope, log)
  }
}

export function createTerminalHostScopeController(deps: {
  daemonScope: string | null
  ownerId?: string | null
  ownerFilePath: string | null
  setSliceHost: (scope: string | null) => void | Promise<void>
  log: (event: string, details?: Record<string, unknown>) => void
  readScopeUnit?: (pid: number) => Promise<string | null>
  platform?: NodeJS.Platform
}) {
  const ownerKey =
    deps.daemonScope ??
    (deps.ownerId ? `daemon-${deps.ownerId.replace(/[^A-Za-z0-9._-]/g, '-')}` : null)
  let lastHost: { pid: number; scope: string } | null = null
  let lastHostPid: number | null = null
  let ownHostPid: number | null = null
  let chain: Promise<void> = Promise.resolve()

  const applyControllerChange = async ({
    hostPid,
    commitOwner,
    cleanRelease
  }: {
    hostPid: number | null
    commitOwner?: boolean
    cleanRelease?: boolean
  }): Promise<void> => {
    if (hostPid !== null) {
      lastHostPid = hostPid
      ownHostPid = hostPid
      const unit = await (deps.readScopeUnit ?? readProcessScopeUnit)(hostPid)
      const nextScope = isTerminalHostScopeUnit(unit) ? unit : null
      if (lastHost && lastHost.pid !== hostPid) {
        await stopDeadTerminalHostScope(lastHost, deps.log)
      }
      const ownerHostLabel = nextScope ?? (deps.ownerId ? `pid:${hostPid}` : null)
      if (commitOwner && ownerKey && deps.ownerFilePath && ownerHostLabel) {
        try {
          await writeTerminalHostOwnerFile(deps.ownerFilePath, ownerKey, ownerHostLabel)
        } catch (error) {
          deps.log('terminal-host-owner-write-error', {
            hostScope: ownerHostLabel,
            message: String(error)
          })
          // On Linux systemd, owner tracking prevents death-watch from stopping an active host; elsewhere it is best-effort.
          if (deps.daemonScope) {
            throw error
          }
        }
      }
      lastHost = nextScope ? { pid: hostPid, scope: nextScope } : null
      await deps.setSliceHost(nextScope)
      return
    }
    lastHostPid = null
    await deps.setSliceHost(null)
    if (cleanRelease) {
      if (lastHost) {
        await stopDeadTerminalHostScope(lastHost, deps.log)
        lastHost = null
      }
      if (ownerKey && deps.ownerFilePath) {
        await unlinkTerminalHostOwnerIfOwned(deps.ownerFilePath, ownerKey)
      }
    }
  }

  return {
    onControllerChange: (change: {
      hostPid: number | null
      commitOwner?: boolean
      cleanRelease?: boolean
    }) => {
      chain = chain.catch(() => {}).then(() => applyControllerChange(change))
      return chain
    },
    commitHostOwnership: () => {
      chain = chain
        .catch(() => {})
        .then(async () => {
          if (!deps.ownerFilePath) {
            return
          }
          if (deps.daemonScope) {
            if (lastHost) {
              await writeTerminalHostOwnerFile(deps.ownerFilePath, deps.daemonScope, lastHost.scope)
            }
            return
          }
          if (deps.ownerId && ownerKey) {
            if (lastHostPid !== null) {
              await writeTerminalHostOwnerFile(deps.ownerFilePath, ownerKey, `pid:${lastHostPid}`)
            }
            return
          }
          // Clear any foreign owner record so an unscoped Linux importer's adopted host is not stopped by the old daemon's death-watch.
          if (lastHost) {
            await rm(deps.ownerFilePath, { force: true })
          }
        })
      return chain
    },
    /**
     * Linux: another daemon's record names this host, so its death-watch stops it; replace it rather than adopt it.
     * macOS: any host this daemon does not own may belong to a dead login session, where every shell gets a login prompt.
     * Only reached with no controller attached; a live owner's host rejects our hello first.
     */
    retireOrphanedHost: async (hostPid: number, shutdownHost: () => Promise<void>) => {
      const owner = deps.ownerFilePath ? await readTerminalHostOwnerFile(deps.ownerFilePath) : null
      if (owner?.ownerScope === ownerKey) {
        return false
      }
      if ((deps.platform ?? process.platform) === 'darwin') {
        // The owner write is best-effort here, so a missing record can still be this daemon's own live host.
        if (hostPid === ownHostPid) {
          return false
        }
        deps.log('terminal-host-orphan-retire', { hostPid, ownerScope: owner?.ownerScope ?? null })
        await shutdownHost()
        if (!(await waitForTargetProcessExit(hostPid, null, ORPHANED_HOST_STOP_TIMEOUT_MS))) {
          throw new Error(`orphaned terminal host ${hostPid} is still running`)
        }
        return true
      }
      if (!owner || !isDaemonScopeUnit(owner.ownerScope)) {
        return false
      }
      const hostScope = await (deps.readScopeUnit ?? readProcessScopeUnit)(hostPid)
      if (owner.hostScope !== hostScope) {
        return false
      }
      deps.log('terminal-host-orphan-retire', { hostScope, ownerScope: owner.ownerScope })
      await shutdownHost()
      // Joins the death-watch's stop job; returns once systemd has emptied the host scope.
      await runProcess({
        program: 'systemctl',
        args: ['--user', 'stop', hostScope],
        env: systemctlEnv(),
        stdio: 'ignore',
        timeoutMs: ORPHANED_HOST_STOP_TIMEOUT_MS
      }).catch(() => null)
      if (!(await isProcessDeadOrZombie(hostPid))) {
        throw new Error(`orphaned terminal host ${hostScope} is still running`)
      }
      return true
    },
    isOwnedByAnotherDaemon: async (): Promise<boolean> => {
      if (!ownerKey || !deps.ownerFilePath) {
        return false
      }
      const current = await readTerminalHostOwnerFile(deps.ownerFilePath)
      return current !== null && current.ownerScope !== ownerKey
    }
  }
}

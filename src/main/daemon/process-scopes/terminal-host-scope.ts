import { spawnProcess } from '@orca/process-host'
import { randomBytes } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { removeChromiumDisabledSessionBus } from '../../pty/shell-startup/chromium-session-bus-env'
import {
  DAEMON_SCOPE_UNIT_PREFIX,
  cgroupPathFromProc,
  scopeUnitFromCgroupPath
} from './daemon-cgroup-scope'

export const TERMINAL_HOST_SCOPE_UNIT_PREFIX = 'orca-terminal-host-'
export const TERMINAL_HOST_OWNER_FILE_NAME = 'pty-host-v1.owner'

export function terminalHostScopeUnitName(id: string): string {
  return `${TERMINAL_HOST_SCOPE_UNIT_PREFIX}${id.replace(/[^A-Za-z0-9:_.-]/g, '-')}.scope`
}

export function terminalHostOwnerFilePath(runtimeDir: string): string {
  return join(runtimeDir, TERMINAL_HOST_OWNER_FILE_NAME)
}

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

export function isDaemonScopeUnit(unit: string | null): boolean {
  return unit?.startsWith(DAEMON_SCOPE_UNIT_PREFIX) === true && unit.endsWith('.scope')
}

export function isTerminalHostScopeUnit(unit: string | null): boolean {
  return unit?.startsWith(TERMINAL_HOST_SCOPE_UNIT_PREFIX) === true && unit.endsWith('.scope')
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
  if (cgroup === null) {
    return null
  }
  const path = cgroupPathFromProc(cgroup)
  return path ? scopeUnitFromCgroupPath(path) : null
}

export async function readTerminalHostOwnerFile(
  ownerFilePath: string
): Promise<{ ownerScope: string; hostScope: string } | null> {
  try {
    const raw = (await readFile(ownerFilePath, 'utf8')).trim()
    const [ownerScope, hostScope] = raw.split(/\s+/)
    if (!isDaemonScopeUnit(ownerScope ?? null) || !isTerminalHostScopeUnit(hostScope ?? null)) {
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
  if (!isDaemonScopeUnit(ownerScope) || !isTerminalHostScopeUnit(hostScope)) {
    return
  }
  const tmpPath = `${ownerFilePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`
  try {
    await writeFile(tmpPath, `${ownerScope} ${hostScope}\n`, { mode: 0o600 })
    await rename(tmpPath, ownerFilePath)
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

async function isProcessDeadOrZombie(pid: number, procRoot = '/proc'): Promise<boolean> {
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    return true
  }
  try {
    const stat = await readFile(join(procRoot, String(pid), 'stat'), 'utf8')
    const rparen = stat.lastIndexOf(')')
    return (
      rparen !== -1 &&
      stat
        .slice(rparen + 1)
        .trimStart()
        .startsWith('Z')
    )
  } catch {
    return true
  }
}

function stopScopeNonBlocking(
  hostScope: string,
  log: (event: string, details?: Record<string, unknown>) => void
): void {
  const env = { ...process.env }
  delete env.DBUS_SESSION_BUS_ADDRESS
  try {
    const child = spawnProcess({
      program: 'systemctl',
      args: ['--user', '--no-block', 'stop', hostScope],
      env,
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
  ownerFilePath: string | null
  setSliceHost: (scope: string | null) => void | Promise<void>
  log: (event: string, details?: Record<string, unknown>) => void
}) {
  let lastHost: { pid: number; scope: string } | null = null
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
      const unit = await readProcessScopeUnit(hostPid)
      const nextScope = isTerminalHostScopeUnit(unit) ? unit : null
      if (lastHost && lastHost.pid !== hostPid) {
        await stopDeadTerminalHostScope(lastHost, deps.log)
      }
      lastHost = nextScope ? { pid: hostPid, scope: nextScope } : null
      await deps.setSliceHost(nextScope)
      if (commitOwner && deps.daemonScope && deps.ownerFilePath && nextScope) {
        await writeTerminalHostOwnerFile(deps.ownerFilePath, deps.daemonScope, nextScope).catch(
          (error) => deps.log('terminal-host-owner-write-error', { message: String(error) })
        )
      }
      return
    }
    await deps.setSliceHost(null)
    if (cleanRelease) {
      if (lastHost) {
        await stopDeadTerminalHostScope(lastHost, deps.log)
        lastHost = null
      }
      if (deps.daemonScope && deps.ownerFilePath) {
        await unlinkTerminalHostOwnerIfOwned(deps.ownerFilePath, deps.daemonScope)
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
          if (deps.daemonScope && deps.ownerFilePath && lastHost) {
            await writeTerminalHostOwnerFile(deps.ownerFilePath, deps.daemonScope, lastHost.scope)
          }
        })
      return chain
    },
    isOwnedByAnotherDaemon: async (): Promise<boolean> => {
      if (!deps.daemonScope || !deps.ownerFilePath) {
        return false
      }
      const current = await readTerminalHostOwnerFile(deps.ownerFilePath)
      return current !== null && current.ownerScope !== deps.daemonScope
    }
  }
}

/**
 * Proof of how a terminal daemon ended: it keeps this file while it serves and removes it as soon as a
 * stop is asked for, so a file left without its process means the daemon crashed. Bun needs it to go
 * back to Node; Node keeps one on Windows and Linux only so that both are counted alike.
 */
import { renameSync, rmSync, writeFileSync } from 'node:fs'
import { readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { isRecord } from '#shared/validation/record'
import { getSystem32ExePath } from '../../windows/windows-command-paths'
import { loadWindowsNativeRegistry } from '../../windows/windows-native-registry'
import { assignHostProcessToKillOnCloseJob } from '../../windows/windows-pty-job'
import type { DaemonRuntime } from '../protocol/daemon-hello-protocol'

// Older versions take every Bun file for a Bun crash, so Node's has another name. The uninstaller deletes both.
const PREFIX: Record<DaemonRuntime, string> = {
  bun: 'bun-daemon-run-',
  node: 'node-daemon-run-'
}
const SUFFIX = '.json'

export type BunDaemonRun = {
  launchNonce: string
  pid: number
  startedAtMs: number
  linuxStartTicks?: string
  bootId: string
  socketPath: string
  tokenPath: string
  /** The app version that started it, which may since have been updated. */
  appVersion?: string
  /** Windows ends processes at sign-out without telling them, and Fast Startup keeps the boot id. */
  windowsLogonId?: string
}

export type DaemonRun = BunDaemonRun & { runtime: DaemonRuntime }

const recordPath = (runtimeDir: string, runtime: DaemonRuntime, launchNonce: string): string =>
  join(runtimeDir, `${PREFIX[runtime]}${launchNonce}${SUFFIX}`)

/** For a daemon of either runtime that this app stops: it may have no time to do this itself. */
export async function removeBunDaemonRun(
  runtimeDir: string,
  launchNonce: string | null
): Promise<void> {
  if (launchNonce) {
    // A file that stays costs one switch to Node; a stop must not fail over it.
    await Promise.all(
      (['bun', 'node'] as const).map((runtime) =>
        rm(recordPath(runtimeDir, runtime, launchNonce), { force: true }).catch(() => {})
      )
    )
  }
}

export const readBunDaemonRuns = (runtimeDir: string): Promise<DaemonRun[]> =>
  readDaemonRuns(runtimeDir, ['bun'])

export async function readDaemonRuns(
  runtimeDir: string,
  runtimes: readonly DaemonRuntime[]
): Promise<DaemonRun[]> {
  const names = await readdir(runtimeDir).catch((): string[] => [])
  const runs = await Promise.all(
    runtimes.flatMap((runtime) =>
      names
        .filter((name) => name.startsWith(PREFIX[runtime]) && name.endsWith(SUFFIX))
        .map(async (name) => {
          const run = await readRun(join(runtimeDir, name))
          return run && name === `${PREFIX[runtime]}${run.launchNonce}${SUFFIX}`
            ? { ...run, runtime }
            : null
        })
    )
  )
  return runs.filter((run) => run !== null)
}

async function readRun(path: string): Promise<BunDaemonRun | null> {
  try {
    const run: unknown = JSON.parse(await readFile(path, 'utf8'))
    return isRecord(run) &&
      typeof run.launchNonce === 'string' &&
      typeof run.pid === 'number' &&
      Number.isSafeInteger(run.pid) &&
      run.pid > 0 &&
      typeof run.startedAtMs === 'number' &&
      typeof run.bootId === 'string' &&
      typeof run.socketPath === 'string' &&
      typeof run.tokenPath === 'string'
      ? {
          launchNonce: run.launchNonce,
          pid: run.pid,
          startedAtMs: run.startedAtMs,
          bootId: run.bootId,
          socketPath: run.socketPath,
          tokenPath: run.tokenPath,
          ...(typeof run.appVersion === 'string' ? { appVersion: run.appVersion } : {}),
          ...(typeof run.linuxStartTicks === 'string'
            ? { linuxStartTicks: run.linuxStartTicks }
            : {}),
          ...(typeof run.windowsLogonId === 'string' ? { windowsLogonId: run.windowsLogonId } : {})
        }
      : null
  } catch {
    return null
  }
}

/** The sign-in this process belongs to; every sign-in gets another one. */
export function readOwnWindowsLogonId(): string | null {
  if (process.platform !== 'win32') {
    return null
  }
  try {
    return loadWindowsNativeRegistry().readLogonSid?.() ?? null
  } catch {
    return null
  }
}

/** For Bun's records only: a program to ask is no price to pay for Node's count. */
export async function askWindowsLogonId(): Promise<string | null> {
  const result = await runProcess({
    program: getSystem32ExePath('whoami.exe'),
    args: ['/logonid'],
    timeoutMs: 5_000,
    maxOutputBytes: 1024
  }).catch(() => null)
  return (result?.code === 0 && /S-1-5-5-\d+-\d+/.exec(result.stdout)?.[0]) || null
}

export type BunDaemonRunRecord = {
  /** Windows only, once a Bun daemon is ready. */
  addSignIn: () => void
  end: () => void
}

/**
 * From its return on, a crash would be noticed. All file work is synchronous: a stop can leave the
 * daemon no time for more, and must never meet a write that is still on its way.
 * Null when nothing could later tell a crash from a restart of the computer.
 */
export function startBunDaemonRun(
  runtimeDir: string,
  run: Omit<BunDaemonRun, 'bootId' | 'windowsLogonId'> & { bootId: string | null },
  runtime: DaemonRuntime = 'bun'
): BunDaemonRunRecord | null {
  const { bootId, launchNonce } = run
  if (!bootId) {
    return null
  }
  const path = recordPath(runtimeDir, runtime, launchNonce)
  let ended = false
  const save = (windowsLogonId: string | null): void => {
    if (ended) {
      return
    }
    try {
      const record = { ...run, bootId, ...(windowsLogonId ? { windowsLogonId } : {}) }
      writeFileSync(`${path}.tmp`, JSON.stringify(record), { mode: 0o600 })
      renameSync(`${path}.tmp`, path)
    } catch {
      // A full disk must not keep the daemon from serving.
    }
  }
  const ownLogonId = readOwnWindowsLogonId()
  save(ownLogonId)
  return {
    addSignIn: () => {
      if (process.platform !== 'win32') {
        return
      }
      // Bun's first child puts this process in a kill-on-close job that can't be released. Unless ours exists first, the terminal host joins both and an update ends every terminal.
      assignHostProcessToKillOnCloseJob()
      if (!ownLogonId) {
        void askWindowsLogonId().then(save)
      }
    },
    end: () => {
      ended = true
      try {
        rmSync(path, { force: true })
      } catch {
        // As above: the stop goes on.
      }
    }
  }
}

/**
 * Proof of how a Bun terminal daemon ended: it keeps this file while it serves and removes it as soon
 * as a stop is asked for, so a file left without its process means the daemon crashed.
 */
import { rmSync } from 'node:fs'
import { readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { isRecord } from '#shared/validation/record'
import { getSystem32ExePath } from '../../windows/windows-command-paths'
import { assignHostProcessToKillOnCloseJob } from '../../windows/windows-pty-job'

const PREFIX = 'bun-daemon-run-'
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

const recordPath = (runtimeDir: string, launchNonce: string): string =>
  join(runtimeDir, `${PREFIX}${launchNonce}${SUFFIX}`)

/** For a daemon that this app stops: it may have no time to do this itself. */
export async function removeBunDaemonRun(
  runtimeDir: string,
  launchNonce: string | null
): Promise<void> {
  if (launchNonce) {
    // A file that stays costs one switch to Node; a stop must not fail over it.
    await rm(recordPath(runtimeDir, launchNonce), { force: true }).catch(() => {})
  }
}

export async function readBunDaemonRuns(runtimeDir: string): Promise<BunDaemonRun[]> {
  const names = await readdir(runtimeDir).catch((): string[] => [])
  const runs = await Promise.all(
    names
      .filter((name) => name.startsWith(PREFIX) && name.endsWith(SUFFIX))
      .map(async (name) => {
        const run = await readRun(join(runtimeDir, name))
        return run && name === `${PREFIX}${run.launchNonce}${SUFFIX}` ? run : null
      })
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
export async function readWindowsLogonId(): Promise<string | null> {
  const result = await runProcess({
    program: getSystem32ExePath('whoami.exe'),
    args: ['/logonid'],
    timeoutMs: 5_000,
    maxOutputBytes: 1024
  }).catch(() => null)
  return (result?.code === 0 && /S-1-5-5-\d+-\d+/.exec(result.stdout)?.[0]) || null
}

export type BunDaemonRunRecord = {
  /** Resolves once a crash would be noticed. */
  saved: Promise<void>
  /** Windows only, once the daemon is ready. */
  addSignIn: () => void
  /** Synchronous, because a stop can leave the daemon no time for more. */
  end: () => void
}

/** Null when nothing could later tell a crash from a restart of the computer. */
export function startBunDaemonRun(
  runtimeDir: string,
  run: Omit<BunDaemonRun, 'bootId' | 'windowsLogonId'> & { bootId: string | null }
): BunDaemonRunRecord | null {
  const { bootId, launchNonce } = run
  if (!bootId) {
    return null
  }
  const path = recordPath(runtimeDir, launchNonce)
  let ended = false
  const remove = (): void => {
    try {
      rmSync(path, { force: true })
    } catch {
      // As above: the stop goes on.
    }
  }
  const save = async (extra?: Pick<BunDaemonRun, 'windowsLogonId'>): Promise<void> => {
    if (ended) {
      return
    }
    try {
      await writeFile(`${path}.tmp`, JSON.stringify({ ...run, bootId, ...extra }), { mode: 0o600 })
      await rename(`${path}.tmp`, path)
    } catch {
      // A full disk must not keep the daemon from serving.
    }
    if (ended) {
      remove()
    }
  }
  const saved = save()
  return {
    saved,
    addSignIn: () => {
      if (process.platform !== 'win32') {
        return
      }
      // Bun's first child puts this process in a kill-on-close job that can't be released. Unless ours exists first, the terminal host joins both and an update ends every terminal.
      assignHostProcessToKillOnCloseJob()
      void Promise.all([readWindowsLogonId(), saved]).then(([windowsLogonId]) =>
        windowsLogonId ? save({ windowsLogonId }) : undefined
      )
    },
    end: () => {
      ended = true
      remove()
    }
  }
}

import { spawnProcess } from '@orca/process-host'
import { constants } from 'node:fs'
import { access } from 'node:fs/promises'
import { release } from 'node:os'
import { dirname, join } from 'node:path'
import { getAppEnvironment, hasAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { unrefTimer } from '../../../shared/timers/unref-timer'
import type { HostedWorkerThread } from '../../utility-worker-host/utility-worker-host-protocol'
import {
  RustJournalReaderWorker,
  type RustReaderChildProcess
} from './journal-sql-reader-rust-worker'
import { shareNativeJournalReader } from './journal-sql-reader-native-pool'
import type { JournalSqlReaderWorkerData } from './journal-sql-reader-spawn'

const SHUTDOWN_KILL_MS = 1_000

export function spawnRustReaderChild(
  binary: string,
  workerData: JournalSqlReaderWorkerData
): RustReaderChildProcess {
  return spawnProcess({
    program: binary,
    args: [workerData.filename, workerData.originalFilename],
    cwd: dirname(process.execPath),
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    serialization: 'json',
    env: {
      ORCA_BACKGROUND_LAUNCH: '1',
      ...(process.env.PATH ? { PATH: process.env.PATH } : {}),
      ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {})
    }
  })
}

export function stopRustReaderChild(child: RustReaderChildProcess): Promise<void> {
  const exited = new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve()
      return
    }
    child.once('exit', () => resolve())
  })
  if (child.connected) {
    try {
      child.send({ type: 'shutdown' })
    } catch {
      child.kill()
    }
  } else {
    child.kill()
  }
  const killTimer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill()
    }
  }, SHUTDOWN_KILL_MS)
  unrefTimer(killTimer)
  return exited.finally(() => clearTimeout(killTimer))
}

export type NativeJournalReaderHost = {
  platform: NodeJS.Platform
  arch: string
  desktop: boolean
  packaged: boolean
  appPath: string
  resourcesPath?: string
  release: string
  argv: readonly string[]
  env: NodeJS.ProcessEnv
}

async function canExecute(path: string): Promise<boolean> {
  try {
    await access(path, constants.X_OK)
    return true
  } catch {
    return false
  }
}

export async function resolveNativeJournalReader(
  host: NativeJournalReaderHost,
  executable: (path: string) => Promise<boolean> | boolean = canExecute
): Promise<string | null> {
  if (
    host.env.ORCA_USE_RUST_JOURNAL_READER !== '1' ||
    !host.desktop ||
    (host.platform !== 'darwin' && host.platform !== 'linux') ||
    host.argv.includes('--serve') ||
    (host.platform === 'linux' &&
      (host.env.WSL_DISTRO_NAME || host.env.WSL_INTEROP || /microsoft/i.test(host.release)))
  ) {
    return null
  }
  const name = 'orca-journal-reader'
  const path = host.packaged
    ? host.resourcesPath && join(host.resourcesPath, 'bin', name)
    : join(host.appPath, 'native', name, '.build', `${host.platform}-${host.arch}`, name)
  return path && (await executable(path)) ? path : null
}

function currentNativeJournalReaderHost(): NativeJournalReaderHost | null {
  if (!hasAppEnvironment()) {
    return null
  }
  const app = getAppEnvironment()
  return {
    platform: process.platform,
    arch: process.arch,
    desktop: Boolean(process.versions.electron) && process.env.ELECTRON_RUN_AS_NODE !== '1',
    packaged: app.isPackaged(),
    appPath: app.getAppPath(),
    resourcesPath: process.resourcesPath,
    release: release(),
    argv: process.argv,
    env: process.env
  }
}

let cachedNativeJournalReader: string | null | undefined
let pendingNativeJournalReader: Promise<string | null> | null = null

export function shouldAttemptNativeJournalReader(): boolean {
  return process.env.ORCA_USE_RUST_JOURNAL_READER === '1' && hasAppEnvironment()
}

export function warmNativeJournalReader(): void {
  if (!shouldAttemptNativeJournalReader()) {
    return
  }
  void getNativeJournalReaderPath()
}

function getNativeJournalReaderPath(): Promise<string | null> {
  if (cachedNativeJournalReader !== undefined) {
    return Promise.resolve(cachedNativeJournalReader)
  }
  if (!pendingNativeJournalReader) {
    const host = currentNativeJournalReaderHost()
    pendingNativeJournalReader = (
      host ? resolveNativeJournalReader(host) : Promise.resolve(null)
    ).then((resolved) => {
      cachedNativeJournalReader = resolved
      pendingNativeJournalReader = null
      return resolved
    })
  }
  return pendingNativeJournalReader
}

const spawnSharedRustReader = shareNativeJournalReader(spawnRustReaderChild, stopRustReaderChild)

export function spawnNativeJournalReader(
  workerData: JournalSqlReaderWorkerData,
  spawnNode: () => HostedWorkerThread
): HostedWorkerThread {
  return new RustJournalReaderWorker(
    workerData,
    spawnNode,
    getNativeJournalReaderPath,
    spawnSharedRustReader,
    stopRustReaderChild,
    () => {
      cachedNativeJournalReader = null
    }
  )
}

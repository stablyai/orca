import { createHash } from 'node:crypto'
import { constants, watch, type BigIntStats } from 'node:fs'
import { lstat, mkdir, open, realpath } from 'node:fs/promises'
import { createServer } from 'node:net'
import { constants as osConstants } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { ORCAD_SHUTDOWN_DEADLINE_MS } from '../orcad/host-lifecycle/managed-stop/orcad-stop-deadlines'
import { errnoCodeOrUnknown } from '../../shared/errors/errno-code'
import { hasErrorCode } from '../daemon/endpoint/identity/daemon-process-inspection'
import { initializeMainProcessI18nAndMenu } from './main-window/main-process-i18n-menu'
import { mainProcessState as state } from './main-process-state'
import { markHostShuttingDown } from './quit/host-shutdown-state'
import { initializeReadyFoundation } from './main-process-ready-foundation'
import { initializeReadyRuntimeServices } from './main-process-ready-runtime'
import { releaseDesktopActivationAfter } from './serve-launch/serve-desktop-activation'
import { getCanonicalUserDataPath } from '../persistence/loading-store/user-data-path'
import {
  DaemonRuntimeOwnershipLostError,
  daemonRuntimeOwner,
  fenceDaemonRuntimeOwner,
  installDaemonRuntimeOwnerVerification
} from '../daemon/transport/client/daemon-client-socket-connect'
import {
  initializeMainProcessRuntimeLaunch,
  type MainProcessRuntimeLaunchOptions
} from './runtime-startup/main-process-runtime-launch'

export async function initializeMainProcessReady(
  launchOptions: MainProcessRuntimeLaunchOptions
): Promise<void> {
  const options: MainProcessRuntimeLaunchOptions = {
    ...launchOptions,
    openMainWindow: releaseDesktopActivationAfter(
      state.desktopActivationGate,
      launchOptions.openMainWindow
    )
  }
  try {
    const lock = await acquireRuntimeOwnerLock(getCanonicalUserDataPath(), fenceDaemonRuntimeOwner)
    installDaemonRuntimeOwnerVerification(lock.verify)
    daemonRuntimeOwner.throwIfAborted()
    await initializeReadyFoundation()
    await state.wslMoveStartupRewriteReady
    await initializeReadyRuntimeServices()
    // Window creation can proceed while translations and the native menu initialize.
    const i18nAndMenuReady = initializeMainProcessI18nAndMenu()
    state.mainProcessI18nReady = i18nAndMenuReady.catch(() => {})
    // Join both branches before cleanup can close the profile writer.
    const results = await Promise.allSettled([
      i18nAndMenuReady,
      initializeMainProcessRuntimeLaunch(options)
    ])
    for (const result of results) {
      if (result.status === 'rejected') {
        throw result.reason
      }
    }
  } catch (error) {
    // Startup now exits after failure; reopening would use a closing profile writer.
    markHostShuttingDown()
    state.desktopActivationGate = null
    const { closeDesktopCoreAfterStartupFailure } =
      await import('../core-desktop/desktop-core-startup-failure')
    await closeDesktopCoreAfterStartupFailure(state.core, {
      store: state.store,
      releaseAdmission: () => {
        state.profileStateAdmission?.release()
        state.profileStateAdmission = undefined
      }
    })
    throw error
  }
}

export const RUNTIME_OWNER_LOCK_FILE = 'runtime-owner.lock'

class RuntimeOwnerBusy extends Error {}

const RETRYABLE_OWNER_STAT_ERRORS = new Set([
  'EAGAIN',
  'EBUSY',
  'EINTR',
  'EIO',
  'EMFILE',
  'ENFILE',
  'ESTALE',
  'ETIMEDOUT',
  'EWOULDBLOCK'
])

async function readRuntimeOwnerPath(path: string): Promise<BigIntStats> {
  let wasMissing = false
  for (let attempt = 0; ; attempt++) {
    try {
      return await lstat(path, { bigint: true })
    } catch (error) {
      const code = errnoCodeOrUnknown(error)
      const missing = code === 'ENOENT'
      if (missing && wasMissing) {
        throw new DaemonRuntimeOwnershipLostError(`The runtime owner file is missing: ${path}`)
      }
      if (attempt >= 2 || (!missing && !RETRYABLE_OWNER_STAT_ERRORS.has(code))) {
        throw error
      }
      wasMissing = missing
      await delay(25)
    }
  }
}

type RuntimeOwnerLock = {
  verify(): Promise<void>
  release(): Promise<void>
}

let posixFlock: Promise<(fd: number) => void> | undefined

async function loadPosixFlock(): Promise<(fd: number) => void> {
  const { default: ffi } = await import('koffi')
  const libc = ffi.load(null)
  const flock = libc.func('int flock(int fd, int operation)')
  return (fd) => {
    // LOCK_EX | LOCK_NB. Closing a different descriptor cannot release this lock.
    if (flock(fd, 2 | 4) !== 0) {
      const code = ffi.errno()
      if (code === osConstants.errno.EAGAIN || code === osConstants.errno.EWOULDBLOCK) {
        throw new RuntimeOwnerBusy()
      }
      throw new Error(`Could not lock the runtime owner file (errno ${code})`)
    }
  }
}

async function lockPosixProfile(directory: string, onLoss: () => void): Promise<RuntimeOwnerLock> {
  const flock = await (posixFlock ??= loadPosixFlock())
  const path = join(directory, RUNTIME_OWNER_LOCK_FILE)
  const file = await open(
    path,
    constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    0o600
  )
  let monitor: ReturnType<typeof watch> | undefined
  let released = false
  try {
    const held = await file.stat({ bigint: true })
    if (!held.isFile()) {
      throw new Error(`The runtime owner lock is not a regular file: ${path}`)
    }
    flock(file.fd)
    const verify = async (): Promise<void> => {
      if (released || file.fd === -1) {
        throw new DaemonRuntimeOwnershipLostError(`The runtime owner file is closed: ${path}`)
      }
      const named = await readRuntimeOwnerPath(path)
      if (held.dev !== named.dev || held.ino !== named.ino) {
        throw new DaemonRuntimeOwnershipLostError(`The runtime owner file was replaced: ${path}`)
      }
    }
    const checkOwnership = (): void => {
      void verify().catch((error: unknown) => {
        if (!released && error instanceof DaemonRuntimeOwnershipLostError) {
          onLoss()
        }
      })
    }
    monitor = watch(path, { persistent: false }, checkOwnership)
    monitor.on('error', checkOwnership)
    await verify()
    return {
      verify,
      async release() {
        released = true
        monitor?.close()
        await file.close()
      }
    }
  } catch (error) {
    monitor?.close()
    await file.close()
    throw error
  }
}

async function lockWindowsProfile(
  directory: string,
  onLoss: () => void
): Promise<RuntimeOwnerLock> {
  const scope = createHash('sha256').update(directory.toLowerCase()).digest('hex')
  const server = createServer((socket) => socket.destroy())
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(`\\\\?\\pipe\\orca-runtime-owner-${scope}`, () => {
        server.off('error', reject)
        server.on('error', () => {
          if (!server.listening) {
            onLoss()
          }
        })
        resolve()
      })
    })
  } catch (error) {
    if (hasErrorCode(error, 'EADDRINUSE')) {
      throw new RuntimeOwnerBusy()
    }
    throw error
  }
  server.unref()
  return {
    async verify() {
      if (!server.listening) {
        throw new DaemonRuntimeOwnershipLostError('The runtime owner pipe is closed')
      }
    },
    release: () => new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

export async function acquireRuntimeOwnerLock(
  directory: string,
  onLoss: () => void,
  waitMs = ORCAD_SHUTDOWN_DEADLINE_MS
): Promise<RuntimeOwnerLock> {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const canonicalDirectory = await realpath(directory)
  const deadline = performance.now() + waitMs
  const lock = process.platform === 'win32' ? lockWindowsProfile : lockPosixProfile
  for (;;) {
    try {
      return await lock(canonicalDirectory, onLoss)
    } catch (error) {
      if (!(error instanceof RuntimeOwnerBusy)) {
        throw error
      }
      const remaining = deadline - performance.now()
      if (remaining <= 0) {
        throw new Error(`Another Orca runtime owns this profile: ${directory}`)
      }
      await delay(Math.min(250, remaining))
    }
  }
}

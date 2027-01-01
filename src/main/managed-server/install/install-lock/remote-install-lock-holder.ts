import { once } from 'node:events'
import type { RemoteCommandChannel, RemoteInstallTransport } from '../remote-install-transport'
import { isSshOrcadHostTarget, type OrcadHostTransport } from '../orcad-host-transport'
import type { RemoteHostPlatform } from '../../../ssh/remote-host/ssh-remote-platform'
import type { InstallLockOwnerFile } from './remote-install-lock-commands'
import {
  execCommand,
  isUnconfirmedSshCommandTermination
} from '../../../ssh/remote-exec/remote-exec-command'
import { isSshSessionLimitError } from '../../../ssh/connection/ssh-session-limit-error'
import {
  INSTALL_LOCK_HOLDER_HELD,
  INSTALL_LOCK_HOLDER_MARK,
  INSTALL_LOCK_HOLDER_READY,
  installLockHolderCommand,
  installLockHolderUnmarkCommand
} from './remote-install-lock-holder-commands'

const HOLDER_ANSWER_TIMEOUT_MS = 15_000
const HOLDER_PROBE_READY = 'HOLDER_PROBE_READY'
const UNMARK_ATTEMPTS = 2
// Long enough for any line isSshSessionLimitError matches; bounds work when input has no newlines.
const MAX_KEPT_TAIL_CHARS = 1_024

function createLineScanner(
  onLine: (line: string, complete: boolean) => void
): (chunk: Buffer | string) => void {
  let tail = ''
  return (chunk) => {
    const lines = (tail + chunk.toString()).split(/\r?\n/u)
    tail = lines.pop() ?? ''
    for (const line of lines) {
      onLine(line, true)
    }
    if (tail) {
      onLine(tail, false)
    }
    if (tail.length > MAX_KEPT_TAIL_CHARS) {
      tail = tail.slice(-MAX_KEPT_TAIL_CHARS)
    }
  }
}

async function closeChannel(channel: RemoteCommandChannel, closed: boolean): Promise<void> {
  const done =
    !closed && once(channel, 'close', { signal: AbortSignal.timeout(1_000) }).catch(() => {})
  channel.resume()
  channel.stderr.resume()
  channel.close()
  await done
}

/** The distro never confirmed an abandoned holder's mark was cleared, so installing is unsafe. */
class InstallLockUnmarkError extends Error {
  constructor(cause: unknown) {
    super(
      'Orca couldn’t set up its install in this distro because the distro stopped answering, so it stopped. Try connecting again.',
      { cause }
    )
    this.name = 'InstallLockUnmarkError'
  }
}

/** A guest process keeping the install lock flock-backed; `lost` settles if it exits before release. */
export type InstallLockHolder = { lost: Promise<void>; release(): void }

/** `fenceable`: the holder file exists in a lock this owner holds, so commands can still be fenced. */
type InstallLockHolderStart = { holder: InstallLockHolder } | { holder: null; fenceable: boolean }

/** Without a confirmed holder the lock is left unmarked, so contenders keep the age rules. */
export async function startInstallLockHolder(
  conn: RemoteInstallTransport,
  lockDir: string,
  owner: InstallLockOwnerFile,
  signal?: AbortSignal,
  ssh = false
): Promise<InstallLockHolderStart> {
  signal?.throwIfAborted()
  let channel: Awaited<ReturnType<RemoteInstallTransport['exec']>>
  try {
    channel = await conn.exec(installLockHolderCommand(lockDir, owner), { signal })
  } catch (error) {
    signal?.throwIfAborted()
    console.warn('[ssh] Install lock holder did not start; keeping an unbacked lock', error)
    return { holder: null, fenceable: false }
  }
  const seen = new Set<string>()
  const scanHolder = createLineScanner((line, complete) => {
    if (complete && (line === INSTALL_LOCK_HOLDER_READY || line === INSTALL_LOCK_HOLDER_HELD)) {
      seen.add(line)
    }
  })
  let released = false
  let closed = false
  let notify: () => void = () => {}
  const closedOrLine = (): void => notify()
  const onData = (chunk: Buffer | string): void => {
    scanHolder(chunk)
    closedOrLine()
  }
  const onClose = (): void => {
    closed = true
    closedOrLine()
  }
  channel.on('data', onData)
  channel.on('close', onClose)
  channel.on('error', onClose)
  channel.stderr.on('data', () => {})
  const waitFor = (line: string): Promise<boolean> =>
    new Promise((resolve) => {
      const check = (): void => {
        if (seen.has(line)) {
          finish(true)
        } else if (closed || signal?.aborted) {
          finish(false)
        }
      }
      const timer = setTimeout(() => finish(false), HOLDER_ANSWER_TIMEOUT_MS)
      const finish = (answered: boolean): void => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', check)
        notify = () => {}
        resolve(answered)
      }
      notify = check
      signal?.addEventListener('abort', check, { once: true })
      check()
    })
  const close = (): void => {
    channel.off('data', onData)
    channel.resume()
    channel.close()
  }

  // Closing stdin before `mark` means the holder exits on EOF without ever marking the lock.
  if (!(await waitFor(INSTALL_LOCK_HOLDER_READY))) {
    close()
    signal?.throwIfAborted()
    return { holder: null, fenceable: false }
  }
  if (ssh) {
    // Require two extra sessions beside the holder so MaxSessions 1-2 keep today's rules.
    const timeout = AbortSignal.timeout(HOLDER_ANSWER_TIMEOUT_MS)
    const probeSignal = signal ? AbortSignal.any([signal, timeout]) : timeout
    const probeCmd = `echo; echo ${HOLDER_PROBE_READY}; IFS= read -r _`
    const spare = await conn.exec(probeCmd, { signal: probeSignal }).catch(() => null)
    let ok = false
    if (spare) {
      let spareClosed = false
      let answered = false
      let refused = false
      const scanProbe = createLineScanner((line, complete) => {
        if (complete && line === HOLDER_PROBE_READY) {
          answered = true
        }
      })
      const watchLimit = (onHit?: () => void) => {
        const scan = createLineScanner((line) => {
          if (!refused && isSshSessionLimitError(new Error(line))) {
            refused = true
          }
        })
        return (c: Buffer | string): void => {
          scan(c)
          onHit?.()
        }
      }
      try {
        const ready = await new Promise<boolean>((resolve) => {
          let settled = false
          const check = (): void => {
            if (settled) {
              return
            }
            const stop = refused || spareClosed || closed || probeSignal.aborted
            const found = !stop && answered
            if (stop || found) {
              settled = true
              notify = () => {}
              probeSignal.removeEventListener('abort', check)
              resolve(found)
            }
          }
          const onSpareClose = (): void => {
            spareClosed = true
            check()
          }
          spare.on('close', onSpareClose).on('error', onSpareClose)
          spare.on('data', (c: Buffer | string) => {
            scanProbe(c)
            check()
          })
          spare.stderr.on('data', watchLimit(check))
          notify = check
          probeSignal.addEventListener('abort', check, { once: true })
          check()
        })
        if (ready) {
          const opts = { wrapCommand: true, signal: probeSignal, onStderr: watchLimit() }
          const ran = await execCommand(conn, ':', opts).then(
            () => true,
            () => false
          )
          ok = ran && !closed && !spareClosed && !refused
        }
      } finally {
        await closeChannel(spare, spareClosed)
      }
    }
    if (!ok) {
      await closeChannel(channel, closed)
      signal?.throwIfAborted()
      return { holder: null, fenceable: false }
    }
  }
  channel.write(`${INSTALL_LOCK_HOLDER_MARK}\n`)
  if (!(await waitFor(INSTALL_LOCK_HOLDER_HELD))) {
    // It may have marked the lock before going quiet: let it exit, then clear any mark.
    close()
    signal?.throwIfAborted()
    console.warn('[ssh] Install lock holder did not confirm; keeping an unbacked lock')
    let unmarkError: unknown
    for (let attempt = 0; attempt < UNMARK_ATTEMPTS; attempt++) {
      try {
        await execCommand(conn, installLockHolderUnmarkCommand(lockDir, owner), {
          wrapCommand: true,
          signal
        })
        return { holder: null, fenceable: true }
      } catch (error) {
        if (isUnconfirmedSshCommandTermination(error)) {
          throw error
        }
        signal?.throwIfAborted()
        unmarkError = error
      }
    }
    // A mark may outlive its holder and invite a takeover mid-install: stop, and let cleanup remove the lock.
    throw ssh ? unmarkError : new InstallLockUnmarkError(unmarkError)
  }
  channel.off('data', onData)
  channel.resume()
  const lost = new Promise<void>((resolve) => {
    const settle = (): void => {
      if (!released) {
        resolve()
      }
    }
    if (closed) {
      settle()
    }
    channel.once('close', settle)
    channel.once('error', settle)
  })
  return {
    holder: {
      lost,
      release: () => {
        if (!released) {
          released = true
          channel.close()
        }
      }
    }
  }
}

export function isLinuxSshLockHost(conn: OrcadHostTransport, host: RemoteHostPlatform): boolean {
  const target = conn.getTarget?.()
  return host.os === 'linux' && Boolean(target && isSshOrcadHostTarget(target))
}

/** Linux SSH: back the lock only when two extra channels work; on holder loss, unmark and keep running. */
export async function startSshInstallLockHolder(
  target: {
    conn: OrcadHostTransport & { readonly canRunConcurrentExecCommands?: () => boolean }
    host: RemoteHostPlatform
    signal?: AbortSignal
  },
  lockDir: string,
  owner: InstallLockOwnerFile
): Promise<InstallLockHolder | null> {
  const { conn, host, signal } = target
  if (!isLinuxSshLockHost(conn, host) || conn.canRunConcurrentExecCommands?.() === false) {
    return null
  }
  const { holder } = await startInstallLockHolder(conn, lockDir, owner, signal, true)
  const unmark = installLockHolderUnmarkCommand(lockDir, owner)
  void holder?.lost.then(() =>
    execCommand(conn, unmark, { wrapCommand: true, signal }).catch((error: unknown) =>
      console.warn('[ssh] Could not clear mark after install lock holder exited', error)
    )
  )
  return holder
}

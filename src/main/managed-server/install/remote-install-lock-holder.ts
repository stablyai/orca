import type { RemoteInstallTransport } from './remote-install-transport'
import { isSshOrcadHostTarget, type OrcadHostTransport } from './orcad-host-transport'
import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import type { InstallLockOwnerFile } from './remote-install-lock-commands'
import {
  execCommand,
  isUnconfirmedSshCommandTermination
} from '../../ssh/remote-exec/remote-exec-command'
import { isSshSessionLimitError } from '../../ssh/connection/ssh-session-limit-error'
import {
  INSTALL_LOCK_HOLDER_HELD,
  INSTALL_LOCK_HOLDER_MARK,
  INSTALL_LOCK_HOLDER_READY,
  installLockHolderCommand,
  installLockHolderUnmarkCommand
} from './remote-install-lock-holder-commands'

const HOLDER_ANSWER_TIMEOUT_MS = 15_000
const UNMARK_ATTEMPTS = 2
const activeSshHolders = new WeakMap<object, Set<object>>()
export const hasActiveSshInstallLockHolder = (conn: object): boolean =>
  Boolean(activeSshHolders.get(conn)?.size)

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
  let stdout = ''
  let released = false
  let closed = false
  let notify: () => void = () => {}
  const closedOrLine = (): void => notify()
  const onData = (chunk: Buffer | string): void => {
    stdout += chunk.toString()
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
        if (stdout.split(/\r?\n/u).includes(line)) {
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
    let refused: unknown
    const ok = await execCommand(conn, ':', {
      wrapCommand: true,
      signal,
      onStderr: (stderr) => {
        if (isSshSessionLimitError(new Error(stderr))) {
          refused = stderr.trim()
        }
      }
    }).then(
      () => !closed && !refused,
      (error) => {
        refused = error
        return false
      }
    )
    if (!ok) {
      if (refused) {
        console.warn(
          '[ssh] Second channel refused beside lock holder; keeping an unbacked lock',
          refused
        )
      }
      close()
      if (!closed) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 1_000)
          channel.once('close', () => {
            clearTimeout(timer)
            resolve()
          })
        })
      }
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
  const active = ssh && !closed ? (activeSshHolders.get(conn) ?? new Set()) : null
  if (active) {
    activeSshHolders.set(conn, active.add(channel))
  }
  const lost = new Promise<void>((resolve) => {
    const settle = (): void => {
      active?.delete(channel)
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
          active?.delete(channel)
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

/** Linux SSH: back the lock only when a second channel works; on holder loss, unmark and keep running. */
export async function startSshInstallLockHolder(
  target: {
    conn: OrcadHostTransport & { readonly canRunConcurrentExecCommands?: () => boolean }
    host: RemoteHostPlatform
    signal?: AbortSignal
  },
  lockDir: string,
  owner: InstallLockOwnerFile
): Promise<InstallLockHolder | null> {
  if (
    !isLinuxSshLockHost(target.conn, target.host) ||
    target.conn.canRunConcurrentExecCommands?.() === false
  ) {
    return null
  }
  const { holder } = await startInstallLockHolder(target.conn, lockDir, owner, target.signal, true)
  if (!holder) {
    return null
  }
  void holder.lost.then(() =>
    execCommand(target.conn, installLockHolderUnmarkCommand(lockDir, owner), {
      wrapCommand: true,
      signal: target.signal
    }).catch((error: unknown) =>
      console.warn('[ssh] Could not clear mark after install lock holder exited', error)
    )
  )
  return holder
}

import { signalPosixPtyProcessGroups } from '../../pty/process-retirement/posix-pty-process-groups'
import { signalPosixPtyForegroundGroup } from '../../pty/process-retirement/posix-pty-foreground-group'
import { readPtyForegroundGroup } from '../../pty/process-retirement/pty-master-foreground-observation'
import { readPtsName } from '../../pty/process-retirement/node-pty-pts-name'

/** A stop or continue on POSIX: it must reach every process group of the PTY, which a native
 *  signaller (it signals the shell's pid only) does not do. */
export function isPosixPause(sig: string, platform = process.platform): boolean {
  return platform !== 'win32' && (sig === 'SIGSTOP' || sig === 'SIGCONT')
}

/** Sends a signal to a POSIX PTY without a native signaller, and every pause or resume.
 *  Pausing must reach the agent, not only its shell: every group of the PTY stops and resumes together,
 *  in order, so a resume sent right after a pause never lands before it. A pause or resume resolves
 *  whether it was delivered, so a caller never records a stop the kernel refused. */
export function createPtySignalRouter(
  proc: { pid: number },
  ownsRoot: () => boolean
): (sig: string) => Promise<boolean> | undefined {
  let pauseQueue: Promise<boolean> = Promise.resolve(true)
  return (sig) => {
    const signalRootPid = (): boolean => {
      try {
        process.kill(proc.pid, sig)
        return true
      } catch {
        return false
      }
    }
    if (sig === 'SIGSTOP' || sig === 'SIGCONT') {
      pauseQueue = pauseQueue
        .then(() => signalPosixPtyProcessGroups(proc.pid, sig, signalRootPid, { ownsRoot }))
        .catch(() => false)
      return pauseQueue
    }
    // SIGWINCH belongs to the tty foreground group; destructive signals keep the root-pid target.
    if (sig === 'SIGWINCH') {
      void signalPosixPtyForegroundGroup(proc.pid, readPtsName(proc), sig, signalRootPid, {
        readForegroundGroup: () => readPtyForegroundGroup(proc),
        ownsRoot
      })
      return undefined
    }
    signalRootPid()
    return undefined
  }
}

import { signalPosixPtyProcessGroups } from '../../pty/process-retirement/posix-pty-process-groups'
import { signalPosixPtyForegroundGroup } from '../../pty/process-retirement/posix-pty-foreground-group'
import { readPtyForegroundGroup } from '../../pty/process-retirement/pty-master-foreground-observation'
import { readPtsName } from '../../pty/process-retirement/node-pty-pts-name'

/** Sends a signal to a POSIX PTY without a native signaller.
 *  Pausing must reach the agent, not only its shell: every group of the PTY stops and resumes together,
 *  in order, so a resume sent right after a pause never lands before it. */
export function createPtySignalRouter(
  proc: { pid: number },
  ownsRoot: () => boolean
): (sig: string) => void {
  let pauseQueue: Promise<void> = Promise.resolve()
  return (sig) => {
    const signalRootPid = (): void => {
      try {
        process.kill(proc.pid, sig)
      } catch {}
    }
    if (sig === 'SIGSTOP' || sig === 'SIGCONT') {
      pauseQueue = pauseQueue
        .then(() => signalPosixPtyProcessGroups(proc.pid, sig, signalRootPid, { ownsRoot }))
        .catch(() => {})
      return
    }
    // SIGWINCH belongs to the tty foreground group; destructive signals keep the root-pid target.
    if (sig === 'SIGWINCH') {
      void signalPosixPtyForegroundGroup(proc.pid, readPtsName(proc), sig, signalRootPid, {
        readForegroundGroup: () => readPtyForegroundGroup(proc),
        ownsRoot
      })
      return
    }
    signalRootPid()
  }
}

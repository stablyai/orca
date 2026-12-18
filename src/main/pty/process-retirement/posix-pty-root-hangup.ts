import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'
import { ROOT_SHELL_HANGUP_GRACE_MS } from '../../daemon/sessions/immediate-kill-reply-budget'
import type { DescendantTreeVerdict } from './pty-descendant-exit-verification'
import { signalPosixPtyProcessGroups } from './posix-pty-process-groups'

/** Only a root whose descendants all exited is hung up; login(1) wrappers already hung up their child shell. */
export function shouldHangUpPosixPtyRoot(
  verdict: DescendantTreeVerdict,
  shellIsRootChild: boolean
): boolean {
  return verdict === 'exited' && !shellIsRootChild
}

/** SIGKILL would skip a root shell's history save and EXIT traps (#69236), so only it is hung up. Every other job
 * on its PTY, even a HUP-immune one in its own group, dies now: once the root exits its pid and TTY can be reused. */
export async function hangUpPosixPtyRoot(
  rootPid: number,
  hangUpRootAlone: () => void,
  ownsRoot: () => boolean,
  rootExit: Promise<void>
): Promise<void> {
  await signalPosixPtyProcessGroups(rootPid, 'SIGKILL', hangUpRootAlone, {
    ownsRoot,
    rootSignal: 'SIGHUP'
  }).catch(() => {})
  await withTimeout(rootExit, ROOT_SHELL_HANGUP_GRACE_MS, undefined)
}

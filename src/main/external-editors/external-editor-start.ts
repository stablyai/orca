import type { ChildProcess } from 'node:child_process'

/** /bin/sh spawns even when it cannot run the command; its 127/126 exit arrives this soon, a running editor never does. */
const POSIX_SHELL_REFUSAL_GRACE_MS = 1_500

/** Rejects when the editor cannot start. cmd.exe has no codes like /bin/sh's 127 (not found) and 126 (not executable). */
export function waitForEditorStart(child: ChildProcess, throughPosixShell: boolean): Promise<void> {
  return new Promise<void>((resolvePromise, rejectPromise) => {
    let settled = false
    let graceTimer: ReturnType<typeof setTimeout> | undefined
    function cleanup(): void {
      clearTimeout(graceTimer)
      child.off('error', onError)
      child.off('spawn', onSpawn)
      child.off('exit', onExit)
    }
    function settle(callback: () => void): void {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      callback()
    }
    function onError(error: Error): void {
      settle(() => rejectPromise(error))
    }
    function onExit(code: number | null): void {
      if (code !== 127 && code !== 126) {
        settle(resolvePromise)
        return
      }
      // The same rejection a directly spawned missing or non-executable editor gives.
      const error = Object.assign(new Error(`${child.spawnfile} exited with code ${code}`), {
        code: code === 127 ? 'ENOENT' : 'EACCES'
      })
      settle(() => rejectPromise(error))
    }
    function onSpawn(): void {
      child.unref()
      if (!throughPosixShell) {
        settle(resolvePromise)
        return
      }
      child.once('exit', onExit)
      graceTimer = setTimeout(() => settle(resolvePromise), POSIX_SHELL_REFUSAL_GRACE_MS)
    }
    child.once('error', onError)
    child.once('spawn', onSpawn)
  })
}

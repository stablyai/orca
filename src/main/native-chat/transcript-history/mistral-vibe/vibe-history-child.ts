import { spawnProcess } from '@orca/process-host'
import { setTimeout as delay } from 'node:timers/promises'

export function startVibeHistoryChild(command: string, home: string, env: NodeJS.ProcessEnv) {
  const child = spawnProcess({ program: command, args: [], cwd: home, env })
  const exited = new Promise<true>((resolve) => child.once('close', () => resolve(true)))
  const failed = new Promise<Error>((resolve) => {
    child.on('error', resolve)
    for (const stream of [child.stdin, child.stdout, child.stderr]) {
      stream.on('error', resolve)
    }
  })
  child.stderr.resume()
  const stop = async (immediate = false): Promise<void> => {
    // Release owns the last read: buffered stdout must not keep the close event pending.
    child.stdout.destroy()
    try {
      child.stdin.end()
      if (!immediate && (await Promise.race([exited, delay(2_000, false, { ref: false })]))) {
        return
      }
      child.kill('SIGKILL')
    } catch {
      // Even a failed signal can race normal exit; only close proves the home may be removed.
    }
    if (!(await Promise.race([exited, delay(2_000, false, { ref: false })]))) {
      throw new Error('Vibe history reader did not stop')
    }
  }
  return { stdin: child.stdin, stdout: child.stdout, failed, exited, stop }
}

import type { ChildProcess } from 'node:child_process'
import { spawnProcess } from '@orca/process-host'

// Reads the pipes on, so a write doesn't end the program, until they close or the limit ends the group.
const WATCHER_SOURCE = `
const { Socket } = require('node:net')
const [group, limitMs, pipes] = process.argv.slice(1).map(Number)
setTimeout(() => {
  try { if (group) process.kill(-group, 'SIGKILL') } catch {}
  process.exit()
}, limitMs)
let open = pipes
for (let fd = 3; fd < 3 + pipes; fd++) {
  new Socket({ fd, readable: true }).on('error', () => {}).on('close', () => --open || process.exit()).resume()
}`

/**
 * Hands the programs a login profile left on the probe's pipes to a small process of their own, so
 * an owner that must exit now neither ends them early nor leaves them unbounded. False: not started.
 */
export function watchShellProbeLeftovers(
  child: ChildProcess,
  group: number | null,
  limitMs: number
): boolean {
  // A program can hold just one pipe; the other is then destroyed, and spawn refuses it.
  const pipes = [child.stdout, child.stderr].flatMap((pipe) =>
    pipe && !pipe.destroyed ? [pipe] : []
  )
  if (pipes.length === 0) {
    return false
  }
  const args = [group ?? 0, Math.max(0, Math.round(limitMs)), pipes.length].map(String)
  try {
    const watcher = spawnProcess({
      program: process.execPath,
      args: ['-e', WATCHER_SOURCE, ...args],
      detached: true,
      // None of the owner's own pipes: its caller waits for those to close.
      stdio: ['ignore', 'ignore', 'ignore', ...pipes]
    })
    watcher.on('error', () => {})
    if (!watcher.pid) {
      return false
    }
    watcher.unref()
  } catch {
    return false
  }
  // The watcher holds its own copies; closing ours settles the probe.
  for (const pipe of pipes) {
    pipe.destroy()
  }
  return true
}

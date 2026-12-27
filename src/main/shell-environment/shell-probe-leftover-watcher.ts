import type { ChildProcess } from 'node:child_process'
import { spawnProcess } from '@orca/process-host'

// Reads the pipes on, so a write doesn't end the program, until they close or the limit ends the group.
const WATCHER_SOURCE = `
const { Socket } = require('node:net')
const [group, limitMs] = process.argv.slice(1).map(Number)
setTimeout(() => {
  try { if (group) process.kill(-group, 'SIGKILL') } catch {}
  process.exit()
}, limitMs)
let open = 2
for (const fd of [3, 4]) {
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
  if (!child.stdout || !child.stderr) {
    return false
  }
  const watcher = spawnProcess({
    program: process.execPath,
    args: ['-e', WATCHER_SOURCE, String(group ?? 0), String(Math.max(0, Math.round(limitMs)))],
    detached: true,
    // None of the owner's own pipes: its caller waits for those to close.
    stdio: ['ignore', 'ignore', 'ignore', child.stdout, child.stderr]
  })
  watcher.on('error', () => {})
  if (!watcher.pid) {
    return false
  }
  watcher.unref()
  // The watcher holds its own copies; closing ours settles the probe.
  child.stdout.destroy()
  child.stderr.destroy()
  return true
}

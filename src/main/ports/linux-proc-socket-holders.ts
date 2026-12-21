import { readdirSync, readlinkSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import { openDirectorySync, type DirectoryHandle } from '../../shared/open-directory'

const MAX_HOLDERS = 4096
const BUDGET_MS = 250
const YIELD_MS = 5

function canSkip(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return false
  }
  const { code } = error
  return code === 'ENOENT' || code === 'ESRCH' || code === 'EACCES' || code === 'EPERM'
}

// Worker-only. Read the links themselves, never the files they point to.
export async function listProcSocketHolders(
  inodes: readonly number[],
  stopping: () => boolean
): Promise<{ stdout: string } | 'timed out' | 'over capacity' | 'unavailable'> {
  const start = performance.now()
  const deadline = start + BUDGET_MS
  let nextYield = start + YIELD_MS
  async function resume(): Promise<boolean> {
    await setImmediate()
    const now = performance.now()
    nextYield = now + YIELD_MS
    return !stopping() && now < deadline
  }
  const wanted = new Set(inodes)
  let seen = 0
  const holders: string[] = []
  for (const pid of readdirSync('/proc')) {
    if (!/^\d+$/.test(pid)) {
      continue
    }
    if (performance.now() >= nextYield && !(await resume())) {
      return 'timed out'
    }
    const dir = `/proc/${pid}/fd`
    let fds: DirectoryHandle | undefined
    try {
      fds = openDirectorySync(dir)
      for (let fd = fds.readSync(); fd; fd = fds.readSync()) {
        if (performance.now() >= nextYield && !(await resume())) {
          return 'timed out'
        }
        let target: string
        try {
          target = readlinkSync(`${dir}/${fd.name}`)
        } catch (error) {
          if (!canSkip(error)) {
            throw error
          }
          continue
        }
        const socket = /^socket:\[(\d+)\]$/.exec(target)
        if (!socket) {
          continue
        }
        seen++
        if (wanted.has(Number(socket[1]))) {
          if (holders.length >= MAX_HOLDERS) {
            return 'over capacity'
          }
          holders.push(`${pid} ${target}\n`)
        }
      }
    } catch (error) {
      // Bun may report an inaccessible PID on the first directory read.
      if (!canSkip(error)) {
        throw error
      }
    } finally {
      fds?.closeSync()
    }
  }
  if (performance.now() >= deadline) {
    return 'timed out'
  }
  return seen ? { stdout: `${holders.join('')}seen ${seen}\n` } : 'unavailable'
}

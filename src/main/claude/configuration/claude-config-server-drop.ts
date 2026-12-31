import { chmodSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { renameFileWithWindowsRetry } from '#shared/file-write/windows-retry-file-operations'
import { parseJsonWithoutByteOrderMark } from '#shared/text/byte-order-mark'
import { isPlainRecord } from '#shared/validation/plain-record'
import { isPermissionError } from '../../filesystem/permission-errors'

const REPLACE_TRIES = 10

export type ClaudeConfigServerDrop = {
  configFile: string
  /** Each server's key under `projects`, and its name there. */
  servers: readonly (readonly [project: string, name: string])[]
  /** The replacement's name after the config's own; the caller removes one a stopped worker left. */
  stagedSuffix: string
  /** Date.now() after which nothing is written: the caller has stopped waiting. */
  deadline: number
}

const stampOf = (file: string): string => {
  const { ino, size, mtimeNs } = statSync(file, { bigint: true })
  return `${ino}:${size}:${mtimeNs}`
}

function planDrop({ configFile, servers }: ClaudeConfigServerDrop) {
  try {
    const target = realpathSync(configFile)
    const stamp = stampOf(target)
    const config: unknown = parseJsonWithoutByteOrderMark(readFileSync(target, 'utf-8'))
    const projects = isPlainRecord(config) ? config.projects : null
    let changed = false
    for (const [key, name] of servers) {
      const project = isPlainRecord(projects) ? projects[key] : null
      const kept = isPlainRecord(project) ? project.mcpServers : null
      if (isPlainRecord(kept) && Object.hasOwn(kept, name)) {
        delete kept[name]
        changed = true
      }
    }
    return changed ? { target, stamp, text: `${JSON.stringify(config, null, 2)}\n` } : null
  } catch {
    return null
  }
}

/** False when another program saved the file since it was read. */
function replaceUnlessChanged(
  { target, stamp, text }: NonNullable<ReturnType<typeof planDrop>>,
  { stagedSuffix, deadline }: ClaudeConfigServerDrop
): boolean {
  const isCurrent = (): boolean => Date.now() < deadline && stampOf(target) === stamp
  const staged = `${target}${stagedSuffix}`
  try {
    writeFileSync(staged, text, { flag: 'wx', mode: 0o600 })
    chmodSync(staged, statSync(target).mode & 0o777)
    return renameFileWithWindowsRetry(staged, target, isCurrent)
  } catch (error) {
    if (!isPermissionError(error)) {
      throw error
    }
    if (!isCurrent()) {
      return false
    }
    writeFileSync(target, text)
    return true
  } finally {
    rmSync(staged, { force: true })
  }
}

/**
 * Worker only: read to replace is one synchronous stretch, so little time is left for another
 * program's save. A missing or unreadable config stays as it is.
 */
export function dropClaudeConfigServers(drop: ClaudeConfigServerDrop): void {
  for (let attempt = 0; attempt < REPLACE_TRIES; attempt++) {
    const plan = planDrop(drop)
    if (!plan || replaceUnlessChanged(plan, drop)) {
      return
    }
  }
  throw new Error("Claude Code's config kept changing while Orca edited it.")
}

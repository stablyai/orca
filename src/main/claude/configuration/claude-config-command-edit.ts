import { randomUUID } from 'node:crypto'
import { chmodSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import { renameFileWithWindowsRetry } from '#shared/file-write/windows-retry-file-operations'
import { parseJsonWithoutByteOrderMark } from '#shared/text/byte-order-mark'
import { isPlainRecord } from '#shared/validation/plain-record'
import { isPermissionError } from '../../filesystem/permission-errors'
import { lockClaudeConfig, runSerializedForClaudeConfig } from './claude-global-config-lock'

const CLAUDE_STALE_LOCK_MS = 10_000
const REPLACE_TRIES = 10

/** The edited config, or null when there is nothing to change. */
type ConfigEdit = (config: Record<string, unknown>) => Record<string, unknown> | null

const stampOf = (file: string): string => {
  const { ino, size, mtimeNs } = statSync(file, { bigint: true })
  return `${ino}:${size}:${mtimeNs}`
}

function planEdit(configFile: string, edit: ConfigEdit) {
  try {
    const target = realpathSync(configFile)
    const stamp = stampOf(target)
    const config: unknown = parseJsonWithoutByteOrderMark(readFileSync(target, 'utf-8'))
    const edited = isPlainRecord(config) ? edit(config) : null
    return edited && { target, stamp, text: `${JSON.stringify(edited, null, 2)}\n` }
  } catch {
    return null
  }
}

/** False when another program saved the file since it was read. */
function replaceUnlessChanged(target: string, stamp: string, text: string): boolean {
  const isCurrent = (): boolean => stampOf(target) === stamp
  const staged = `${target}.orca-${randomUUID()}.tmp`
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
 * Edits Claude's config where Claude's own commands could: an old lock is dead, and neither a lock
 * it can't take nor a read-only file or folder stops it. A missing or unreadable config stays as it
 * is. Throws, with the file untouched, when it can't be written or other programs keep saving it.
 */
export function editClaudeConfigAsClaude(configFile: string, edit: ConfigEdit): Promise<void> {
  return runSerializedForClaudeConfig(configFile, async () => {
    if (!planEdit(configFile, edit)) {
      return
    }
    const release = await lockClaudeConfig(configFile, CLAUDE_STALE_LOCK_MS).catch(() => null)
    try {
      for (let attempt = 0; attempt < REPLACE_TRIES; attempt++) {
        // One synchronous stretch, so little time is left for another program's save.
        const plan = planEdit(configFile, edit)
        if (!plan || replaceUnlessChanged(plan.target, plan.stamp, plan.text)) {
          return
        }
        await setImmediate()
      }
      throw new Error("Claude Code's config kept changing while Orca edited it.")
    } finally {
      await release?.().catch(() => {})
    }
  })
}

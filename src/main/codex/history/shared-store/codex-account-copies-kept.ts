import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** What later launches may skip or go straight to, by home-relative name; only ever a hint. */
const KEPT_COPIES_FILE = '.orca-history-copies-kept.json'

/** Name to `keptKey` as last compared. */
export type KeptCopies = Record<string, string>

/**
 * `differs`: copies with bytes ~/.codex lacks, compared again once a key changes. `oversized`:
 * copies larger than a launch's budget, so an oversized turn needn't walk the home to find one.
 */
export type KeptRecord = { differs: KeptCopies; oversized: string[] }

export const keptKey = (copyKey: string, original: string, originalKey: string): string =>
  `${copyKey}|${original}|${originalKey}`

export function readKeptCopies(accountHome: string): KeptRecord {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(accountHome, KEPT_COPIES_FILE), 'utf8'))
    if (parsed && typeof parsed === 'object') {
      const differs = 'differs' in parsed ? parsed.differs : null
      const oversized = 'oversized' in parsed ? parsed.oversized : null
      return {
        differs:
          differs && typeof differs === 'object'
            ? Object.fromEntries(
                Object.entries(differs).filter((entry): entry is [string, string] => {
                  return typeof entry[1] === 'string'
                })
              )
            : {},
        oversized: Array.isArray(oversized)
          ? oversized.filter((name): name is string => typeof name === 'string')
          : []
      }
    }
  } catch {
    // Missing or torn: those copies are compared again.
  }
  return { differs: {}, oversized: [] }
}

// Only ever a hint: every copy it names is checked in full before anything is done to it.
export function writeKeptCopies(accountHome: string, record: KeptRecord): void {
  const target = join(accountHome, KEPT_COPIES_FILE)
  const staged = `${target}.${process.pid}.tmp`
  try {
    writeFileSync(staged, `${JSON.stringify({ version: 2, ...record })}\n`)
    renameSync(staged, target)
  } catch {
    try {
      unlinkSync(staged)
    } catch {
      // Nothing staged.
    }
  }
}

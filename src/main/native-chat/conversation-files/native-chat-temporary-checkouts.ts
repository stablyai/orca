import { lstat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import {
  temporaryDirectoryEntries,
  type TemporaryScanBudget
} from './native-chat-temporary-scan-budget.ts'
import { isPnpmStoreVersion } from './native-chat-pnpm-store.ts'
import { isRegenerableEntry } from '../../git/worktrees/removal/regenerable-local-paths.ts'

export type TemporaryCheckoutCursor = { pending: string[]; ready: string[] }

export async function* temporaryGitCheckouts(
  entryPath: string,
  budget: TemporaryScanBudget,
  cursor?: TemporaryCheckoutCursor
): AsyncGenerator<string> {
  const pending = cursor?.pending.length ? cursor.pending : [entryPath]
  if (cursor) {
    cursor.pending = pending
  }
  while (pending.length) {
    await budget.check()
    const checkout = pending.pop()!
    const info = await lstat(checkout)
    if (!info.isDirectory() || info.isSymbolicLink()) {
      continue
    }
    const entries = await temporaryDirectoryEntries(checkout, budget)
    const names = new Set(entries.map((entry) => entry.name))
    if (names.has('HEAD') && names.has('objects') && (names.has('refs') || names.has('config'))) {
      continue
    }
    if (isPnpmStoreVersion(checkout, names)) {
      continue
    }
    if (!entries.some((entry) => entry.name.toLowerCase() === '.git')) {
      if (isRegenerableEntry(basename(checkout), true)) {
        continue
      }
      for (const entry of entries) {
        if (
          entry.isDirectory() &&
          !isRegenerableEntry(entry.name, true) &&
          !entry.name.startsWith('.orca-removing-')
        ) {
          if (pending.length >= 10_000) {
            throw new Error('Too many temporary repository candidates')
          }
          pending.push(join(checkout, entry.name))
        }
      }
      continue
    }
    yield checkout
  }
}

import { mkdirSync, writeFileSync, statSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { observe } from '../../configuration/codex-path-observation'
import {
  CODEX_SYSTEM_RESOURCE_ENTRIES,
  linkTargetsMatch,
  removeSymlinkedResourceIfOwned
} from '../../configuration/homes/codex-home-paths'
import type { CodexSourceChange } from '../../configuration/settings/codex-source-transition'
import { UNSHARE_PENDING, isSharedDirectoryName } from './codex-account-history-fastpath'
import { shareCodexAccountHistory, unshareCodexAccountHistory } from './codex-account-history-links'
import { startCodexThreadLockProbe, WRITER_LOCKS } from './codex-thread-writer-locks'

const resources = new Set<string>(CODEX_SYSTEM_RESOURCE_ENTRIES)
export function historyLinkNames(home: string): string[] {
  return readdirSync(home, { withFileTypes: true })
    .filter((entry) => {
      if (
        !entry.isSymbolicLink() ||
        resources.has(entry.name) ||
        !isSharedDirectoryName(entry.name)
      ) {
        return false
      }
      const target = observe(() => statSync(join(home, entry.name)))
      if (target.kind === 'indeterminate') {
        throw target.error
      }
      return target.kind === 'present' ? target.value.isDirectory() : !entry.name.includes('.')
    })
    .map((entry) => entry.name)
}

export async function retargetHistory(
  change: CodexSourceChange,
  history: NonNullable<CodexSourceChange['history']>,
  links: Map<string, string>,
  names: string[],
  excluded: Set<string>
): Promise<boolean> {
  const { runtimeHomePath: accountHome, selected } = change
  const storeHome = selected.path
  const locks = join(accountHome, WRITER_LOCKS)
  if (excluded.has(WRITER_LOCKS)) {
    return false
  }
  const current = observe(() => statSync(locks))
  if (current.kind === 'indeterminate') {
    throw current.error
  }
  const hold = current.kind === 'present' ? await startCodexThreadLockProbe([locks], true) : null
  if (current.kind === 'present' && hold?.answer !== 'ready') {
    return false
  }
  const args = {
    accountHome,
    storeHome,
    platform: process.platform,
    onWarning: (error: unknown) => console.warn('[codex-account-history]', error)
  }
  try {
    if (!change.isCurrent()) {
      return false
    }
    for (const name of names) {
      const old = links.get(name)
      if (!old || (history.shared && linkTargetsMatch(old, join(storeHome, name)))) {
        continue
      }
      if (hold?.answer === 'ready' && !hold.stillHeld()) {
        return false
      }
      if (!history.shared && !name.endsWith('-locks')) {
        writeFileSync(join(accountHome, UNSHARE_PENDING), '')
      }
      if (!removeSymlinkedResourceIfOwned(join(accountHome, name), old)) {
        return false
      }
      if (!history.shared) {
        mkdirSync(join(accountHome, name))
      }
    }
  } finally {
    if (hold?.answer === 'ready') {
      await hold.release()
    }
  }
  if (!history.shared) {
    return unshareCodexAccountHistory({ ...args, excluded })
  }
  const indexPendingDir =
    selected.identity === change.legacy.identity
      ? history.indexPendingDir
      : `${history.indexPendingDir}-${createHash('sha256').update(selected.identity).digest('hex')}`
  return (
    (await shareCodexAccountHistory({
      ...args,
      indexPendingDir,
      sqliteHome: history.sqliteOverride ? null : storeHome
    })) === 'shared'
  )
}

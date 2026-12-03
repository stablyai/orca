import { watch, type FSWatcher } from 'node:fs'
import { lstat, readlink, stat } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { fileStatSignature } from '../../../filesystem/file-stat-signature'
import type { CodexManagedHookInstallMaterial } from '../definitions/codex-hook-definition'
import type { CodexHookHome } from '../../trust/hooks/codex-hook-orca-approvals'
import type { CodexHookHashes } from '../../trust/hooks/codex-hook-trust-derivation'
import { readAnsweredCodexHookHashes } from '../../trust/hooks/codex-hook-hash-lookup'
import { getCodexHookTrustMemoPath } from '../../trust/hooks/codex-hook-trust-memo'
import { getCodexTrustGrantLedgerPath } from '../../trust/grants/codex-trust-grant-ledger'

const MAX_SETTLED_HOMES = 16

type SettledHomeRecord = {
  stamp: string
  convertedOlderForms: boolean
  watchers: FSWatcher[]
}

const settledByTomlPath = new Map<string, SettledHomeRecord>()

function settledKey(tomlPath: string): string {
  return normalizeRuntimePathForComparison(tomlPath)
}

function closeWatchers(watchers: readonly FSWatcher[]): void {
  for (const watcher of watchers) {
    try {
      watcher.close()
    } catch {
      // Closing an already-closed watcher is a no-op.
    }
  }
}

export function invalidateSettledCodexHookHome(tomlPath: string): void {
  const key = settledKey(tomlPath)
  const record = settledByTomlPath.get(key)
  if (!record) {
    return
  }
  settledByTomlPath.delete(key)
  closeWatchers(record.watchers)
}

export function isCodexHookHomeSettled(
  tomlPath: string,
  stamp: string | null,
  convertOlderForms: boolean
): boolean {
  if (stamp === null) {
    return false
  }
  const record = settledByTomlPath.get(settledKey(tomlPath))
  return (
    record !== undefined &&
    record.stamp === stamp &&
    (!convertOlderForms || record.convertedOlderForms)
  )
}

function canonicalizeHashes(hashes: CodexHookHashes | null): [string, string | null][] | null {
  if (!hashes) {
    return null
  }
  return Object.entries(hashes)
    .filter((entry): entry is [string, string | null] => entry[1] !== undefined)
    .sort(([left], [right]) => left.localeCompare(right))
}

async function statFileEntry(filePath: string): Promise<string | null> {
  try {
    const lstats = await lstat(filePath, { bigint: true })
    if (lstats.isSymbolicLink()) {
      const linkTarget = await readlink(filePath)
      try {
        const targetStats = await stat(filePath, { bigint: true })
        if (!targetStats.isFile()) {
          return null
        }
        return `symlink:${linkTarget}:${fileStatSignature(targetStats)}:${targetStats.mode}`
      } catch (error) {
        return isDefinitiveAbsence(error) ? `dangling:${linkTarget}` : null
      }
    }
    if (!lstats.isFile()) {
      return null
    }
    return `file:${fileStatSignature(lstats)}:${lstats.mode}`
  } catch (error) {
    return isDefinitiveAbsence(error) ? 'absent' : null
  }
}

export async function readSettledCodexHookHomeStamp(
  home: CodexHookHome,
  hashes: CodexHookHashes | null,
  material: Pick<CodexManagedHookInstallMaterial, 'command' | 'events'>
): Promise<string | null> {
  const [hooksStat, tomlStat, memoStat, ledgerStat] = await Promise.all([
    statFileEntry(home.hooksJsonPath),
    statFileEntry(home.tomlPath),
    statFileEntry(getCodexHookTrustMemoPath()),
    statFileEntry(getCodexTrustGrantLedgerPath())
  ])
  if (hooksStat === null || tomlStat === null || memoStat === null || ledgerStat === null) {
    return null
  }
  return JSON.stringify([
    home.homePath,
    home.hooksJsonPath,
    home.tomlPath,
    home.keySourcePaths,
    material.command,
    material.events,
    canonicalizeHashes(hashes),
    readAnsweredCodexHookHashes().map(canonicalizeHashes),
    hooksStat,
    tomlStat,
    memoStat,
    ledgerStat
  ])
}

/**
 * On Linux ext4, coarse kernel timestamps (~4 ms) can hide a same-tick, same-size in-place edit.
 * inotify is synchronous and never delivers pre-watch writes, so a one-shot directory watcher
 * invalidates settled entries immediately while stat signatures remain the primary source of truth.
 */
function armLinuxInvalidationWatchers(home: CodexHookHome, onInvalidate: () => void): FSWatcher[] {
  if (process.platform !== 'linux') {
    return []
  }
  const watchedNames = new Set([basename(home.hooksJsonPath), basename(home.tomlPath)])
  const dirs = new Set([home.homePath, dirname(home.hooksJsonPath), dirname(home.tomlPath)])
  const watchers: FSWatcher[] = []
  for (const dir of dirs) {
    try {
      const watcher = watch(dir, { persistent: false }, (_eventType, filename) => {
        if (!filename || watchedNames.has(filename.toString())) {
          onInvalidate()
        }
      })
      watcher.on('error', onInvalidate)
      watchers.push(watcher)
    } catch {
      // Missing dir or ENOSPC falls back to stat signature comparison.
    }
  }
  return watchers
}

export type SettledHomeVerification = {
  commitIfUnchanged: () => Promise<void>
  disposeIfUncommitted: () => void
}

/**
 * Arms invalidation watchers and snapshots input stamps before a no-write verification pass,
 * committing only when the post-pass stamp still matches the pre-pass stamp with no watcher events.
 */
export async function beginSettledCodexHookHomeVerification(
  home: CodexHookHome,
  args: { hashes: CodexHookHashes | null; convertOlderForms: boolean },
  material: Pick<CodexManagedHookInstallMaterial, 'command' | 'events'>
): Promise<SettledHomeVerification> {
  const key = settledKey(home.tomlPath)
  let invalidated = false
  let committed = false
  let record: SettledHomeRecord | null = null
  const onInvalidate = (): void => {
    invalidated = true
    if (record && settledByTomlPath.get(key) === record) {
      settledByTomlPath.delete(key)
    }
    closeWatchers(watchers)
  }
  const watchers = armLinuxInvalidationWatchers(home, onInvalidate)
  const beforeStamp = await readSettledCodexHookHomeStamp(home, args.hashes, material)
  return {
    commitIfUnchanged: async () => {
      if (invalidated || beforeStamp === null) {
        closeWatchers(watchers)
        return
      }
      const afterStamp = await readSettledCodexHookHomeStamp(home, args.hashes, material)
      if (invalidated || afterStamp === null || afterStamp !== beforeStamp) {
        closeWatchers(watchers)
        return
      }
      invalidateSettledCodexHookHome(home.tomlPath)
      record = {
        stamp: afterStamp,
        convertedOlderForms: args.convertOlderForms,
        watchers
      }
      committed = true
      settledByTomlPath.set(key, record)
      while (settledByTomlPath.size > MAX_SETTLED_HOMES) {
        const oldestKey = settledByTomlPath.keys().next().value
        if (oldestKey === undefined) {
          break
        }
        const oldest = settledByTomlPath.get(oldestKey)
        settledByTomlPath.delete(oldestKey)
        if (oldest) {
          closeWatchers(oldest.watchers)
        }
      }
    },
    disposeIfUncommitted: () => {
      if (!committed) {
        closeWatchers(watchers)
      }
    }
  }
}

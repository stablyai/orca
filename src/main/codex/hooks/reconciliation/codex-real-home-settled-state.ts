import { lstat, readlink, stat } from 'node:fs/promises'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { readNodeFileWithinLimit } from '../../../../shared/file-content/node-bounded-file-reader'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { digestFileContent } from '../../../filesystem/file-content-observation'
import { fileStatSignature } from '../../../filesystem/file-stat-signature'
import { MAX_AGENT_STATE_FILE_BYTES } from '../../configuration/agent-state-file-reader'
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
  installed: boolean
}

const settledByTomlPath = new Map<string, SettledHomeRecord>()

function settledKey(tomlPath: string): string {
  return normalizeRuntimePathForComparison(tomlPath)
}

export function invalidateSettledCodexHookHome(tomlPath: string): void {
  settledByTomlPath.delete(settledKey(tomlPath))
}

export function readSettledCodexHookHome(
  tomlPath: string,
  stamp: string | null,
  convertOlderForms: boolean
): 'installed' | 'unaddable' | null {
  if (stamp === null) {
    return null
  }
  const record = settledByTomlPath.get(settledKey(tomlPath))
  if (
    record === undefined ||
    record.stamp !== stamp ||
    (convertOlderForms && !record.convertedOlderForms)
  ) {
    return null
  }
  return record.installed ? 'installed' : 'unaddable'
}

function canonicalizeHashes(hashes: CodexHookHashes | null): [string, string | null][] | null {
  if (!hashes) {
    return null
  }
  return Object.entries(hashes)
    .filter((entry): entry is [string, string | null] => entry[1] !== undefined)
    .sort(([left], [right]) => left.localeCompare(right))
}

async function stampFileEntry(
  filePath: string,
  includeContentHash: boolean
): Promise<string | null> {
  try {
    const lstats = await lstat(filePath, { bigint: true })
    let prefix: string
    let fileStats = lstats
    if (lstats.isSymbolicLink()) {
      const linkTarget = await readlink(filePath)
      try {
        fileStats = await stat(filePath, { bigint: true })
      } catch (error) {
        return isDefinitiveAbsence(error) ? `dangling:${linkTarget}` : null
      }
      if (!fileStats.isFile()) {
        return null
      }
      prefix = `symlink:${linkTarget}`
    } else {
      if (!lstats.isFile()) {
        return null
      }
      prefix = 'file'
    }
    const statPart = `${prefix}:${fileStatSignature(fileStats)}:${fileStats.mode}`
    if (!includeContentHash) {
      return statPart
    }
    const opened = await readNodeFileWithinLimit(filePath, MAX_AGENT_STATE_FILE_BYTES, {
      regularFileOnly: true
    })
    return `${statPart}:${digestFileContent(opened.buffer)}`
  } catch (error) {
    return isDefinitiveAbsence(error) ? 'absent' : null
  }
}

export async function readSettledCodexHookHomeStamp(
  home: CodexHookHome,
  hashes: CodexHookHashes | null,
  material: Pick<CodexManagedHookInstallMaterial, 'command' | 'events'>
): Promise<string | null> {
  const [hooksStamp, tomlStamp, memoStamp, ledgerStamp] = await Promise.all([
    stampFileEntry(home.hooksJsonPath, true),
    stampFileEntry(home.tomlPath, true),
    stampFileEntry(getCodexHookTrustMemoPath(), false),
    stampFileEntry(getCodexTrustGrantLedgerPath(), false)
  ])
  if (hooksStamp === null || tomlStamp === null || memoStamp === null || ledgerStamp === null) {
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
    hooksStamp,
    tomlStamp,
    memoStamp,
    ledgerStamp
  ])
}

/** Commit only when the post-pass stamp still matches the pre-pass stamp of a no-write pass. */
export async function recordSettledCodexHookHomeIfUnchanged(
  home: CodexHookHome,
  args: { hashes: CodexHookHashes | null; convertOlderForms: boolean },
  material: Pick<CodexManagedHookInstallMaterial, 'command' | 'events'>,
  expectedStamp: string | null,
  installed = true
): Promise<void> {
  if (expectedStamp === null) {
    return
  }
  const afterStamp = await readSettledCodexHookHomeStamp(home, args.hashes, material)
  if (afterStamp === null || afterStamp !== expectedStamp) {
    return
  }
  const key = settledKey(home.tomlPath)
  settledByTomlPath.delete(key)
  settledByTomlPath.set(key, {
    stamp: afterStamp,
    convertedOlderForms: args.convertOlderForms,
    installed
  })
  while (settledByTomlPath.size > MAX_SETTLED_HOMES) {
    const oldestKey = settledByTomlPath.keys().next().value
    if (oldestKey === undefined) {
      break
    }
    settledByTomlPath.delete(oldestKey)
  }
}

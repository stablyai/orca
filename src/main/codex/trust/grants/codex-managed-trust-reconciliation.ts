import { editCodexHookTrust } from '../toml/config-toml-hook-trust-async'
import { readHookTrustContent } from '../toml/config-toml-hook-trust-read'
import { removeHookTrustContent } from '../toml/config-toml-hook-trust-edit'
import type {
  CodexEventLabel,
  CodexHookTrustState,
  CodexTrustEntry
} from '../toml/config-toml-trust'
import {
  codexTrustSourcePathsEqual as codexHookSourcePathsEqual,
  computeCodexTrustKey as computeTrustKey,
  computeCodexTrustedHash as computeTrustedHash,
  getExplicitHomeCodexHookSourcePathAsync,
  normalizeCodexHookTrustLookupKey as normalizeHookTrustKeyForLookup,
  normalizeCodexTrustSourcePath as normalizeCodexHookSourcePath,
  parseCodexTrustKey as parseTrustKey
} from '../identity/codex-trust-identity'
import { getCodexHookTrustSignature } from '../../hooks/definitions/codex-hook-identity'
import { getCodexManagedHookStatusMessage } from '../../hooks/definitions/codex-hook-definition'
import {
  readCodexTrustGrantLedgerHome,
  removeCodexTrustGrantLedgerHome,
  type CodexTrustGrantLedgerHome
} from './codex-trust-grant-ledger'
import type { CodexHookHashes } from '../hooks/codex-hook-trust-derivation'

export async function readCodexTrustGrantLedgerHomeForReconciliation(
  runtimeHomePath: string
): Promise<CodexTrustGrantLedgerHome | null> {
  try {
    return await readCodexTrustGrantLedgerHome(runtimeHomePath)
  } catch {
    return null
  }
}

function getCodexLedgerTrustedHash(
  ledgerHome: CodexTrustGrantLedgerHome | null,
  key: string,
  expectedEntry: CodexTrustEntry
): string | null {
  const granted = ledgerHome?.entries[normalizeHookTrustKeyForLookup(key)]
  return granted?.trustedHash && granted.signature === getCodexHookTrustSignature(expectedEntry)
    ? granted.trustedHash
    : null
}

function addLedgerRecognizedHashes(
  hashes: Set<string>,
  ledgerHomes: readonly (CodexTrustGrantLedgerHome | null)[],
  key: string,
  expectedEntry: CodexTrustEntry
): void {
  for (const ledgerHome of ledgerHomes) {
    const hash = getCodexLedgerTrustedHash(ledgerHome, key, expectedEntry)
    if (hash) {
      hashes.add(hash)
    }
  }
}

/** Read Codex's recorded hashes only for matching Orca hook signatures. */
export async function readLedgerOrcaHashes(
  runtimeHomePath: string,
  command: string,
  timeoutSec: number
): Promise<CodexHookHashes[]> {
  const ledgerHome = await readCodexTrustGrantLedgerHomeForReconciliation(runtimeHomePath)
  return Object.keys(ledgerHome?.entries ?? {}).flatMap((key) => {
    const parts = parseTrustKey(key)
    if (!parts) {
      return []
    }
    const hashes = new Set<string>()
    addLedgerRecognizedHashes(hashes, [ledgerHome], key, {
      ...parts,
      command,
      timeoutSec,
      statusMessage: getCodexManagedHookStatusMessage(command)
    })
    return [...hashes].map((hash) => ({ [parts.eventLabel]: hash }))
  })
}

type CodexManagedHookTrustOwnershipOptions = {
  runtimeHomePath: string
  /** Primary hooks.json path first, followed by equivalent trust-key spellings. */
  sourcePaths: readonly [string, ...string[]]
  command: string
  managedEventLabels: ReadonlySet<CodexEventLabel>
  timeoutSec: number
  /** Explicit native homes resolve their parent before hook discovery. */
  sourceUsesExplicitCodexHome?: boolean
  /** Include prior Codex versions' hashes to recognize older approvals. */
  codexHashes?: readonly CodexHookHashes[]
}

function getCodexManagedHookTrustEntryKeys(
  existingEntries: ReadonlyMap<string, CodexHookTrustState>,
  options: CodexManagedHookTrustOwnershipOptions,
  ledgerHome: CodexTrustGrantLedgerHome | null,
  expectedSourcePath: string
): string[] {
  const [, ...aliases] = options.sourcePaths
  const aliasSourcePaths = aliases.map(normalizeCodexHookSourcePath)
  const ownedKeys: string[] = []
  for (const [key, state] of existingEntries) {
    const parts = parseTrustKey(key)
    if (!parts || !options.managedEventLabels.has(parts.eventLabel)) {
      continue
    }
    const isAlias = aliasSourcePaths.some((alias) =>
      codexHookSourcePathsEqual(parts.sourcePath, alias)
    )
    if (!isAlias && !codexHookSourcePathsEqual(parts.sourcePath, expectedSourcePath)) {
      continue
    }
    const expectedEntry: CodexTrustEntry = {
      sourcePath: expectedSourcePath,
      eventLabel: parts.eventLabel,
      groupIndex: parts.groupIndex,
      handlerIndex: parts.handlerIndex,
      command: options.command,
      timeoutSec: options.timeoutSec,
      statusMessage: getCodexManagedHookStatusMessage(options.command)
    }
    const recognizedHashes = new Set([
      computeTrustedHash(expectedEntry),
      computeTrustedHash({ ...expectedEntry, timeoutSec: undefined })
    ])
    addLedgerRecognizedHashes(recognizedHashes, [ledgerHome], key, expectedEntry)
    if (isAlias) {
      // The ledger records grants under the primary path spelling only.
      addLedgerRecognizedHashes(
        recognizedHashes,
        [ledgerHome],
        computeTrustKey(expectedEntry),
        expectedEntry
      )
    }
    for (const hashes of options.codexHashes ?? []) {
      const codexHash = hashes[parts.eventLabel]
      if (codexHash) {
        recognizedHashes.add(codexHash)
      }
    }
    if (state.trustedHash && recognizedHashes.has(state.trustedHash)) {
      ownedKeys.push(key)
    }
  }
  return ownedKeys
}

export async function removeCodexManagedHookTrustEntries(
  options: CodexManagedHookTrustOwnershipOptions & { tomlPath: string }
): Promise<void> {
  const ledgerHome = await readCodexTrustGrantLedgerHomeForReconciliation(options.runtimeHomePath)
  const [sourcePath] = options.sourcePaths
  const expectedSourcePath = options.sourceUsesExplicitCodexHome
    ? await getExplicitHomeCodexHookSourcePathAsync(sourcePath)
    : normalizeCodexHookSourcePath(sourcePath)
  await editCodexHookTrust(options.tomlPath, 'skip', (content) =>
    removeHookTrustContent(
      content,
      getCodexManagedHookTrustEntryKeys(
        readHookTrustContent(content),
        options,
        ledgerHome,
        expectedSourcePath
      )
    )
  )
  // Keep ownership proof until trust removal succeeds, allowing safe retries.
  await removeCodexTrustGrantLedgerHome(options.runtimeHomePath)
}

export async function removeStaleWslCodexManagedHookTrustEntries(options: {
  tomlPath: string
  runtimeHomePath: string
  desiredEntries: readonly CodexTrustEntry[]
  managedEventLabels: ReadonlySet<CodexEventLabel>
  timeoutSec: number
  buildManagedCommand: (linuxRuntimeHome: string) => string
  priorLedgerHomes?: readonly CodexTrustGrantLedgerHome[]
}): Promise<void> {
  const desiredKeys = new Set(
    options.desiredEntries.map((entry) => normalizeHookTrustKeyForLookup(computeTrustKey(entry)))
  )
  const ledgerHomes = [
    await readCodexTrustGrantLedgerHomeForReconciliation(options.runtimeHomePath),
    ...(options.priorLedgerHomes ?? [])
  ]
  await editCodexHookTrust(options.tomlPath, 'skip', (content) => {
    const ownedKeys: string[] = []
    for (const [key, state] of readHookTrustContent(content)) {
      if (desiredKeys.has(normalizeHookTrustKeyForLookup(key))) {
        continue
      }
      const parts = parseTrustKey(key)
      if (!parts || !options.managedEventLabels.has(parts.eventLabel)) {
        continue
      }
      // Only guest-side WSL trust is owned here; preserve user Windows/remote hooks.
      if (!parts.sourcePath.startsWith('/') || !parts.sourcePath.endsWith('/hooks.json')) {
        continue
      }
      const linuxRuntimeHome = parts.sourcePath.slice(0, -'/hooks.json'.length)
      const command = options.buildManagedCommand(linuxRuntimeHome)
      const expectedEntry: CodexTrustEntry = {
        sourcePath: parts.sourcePath,
        eventLabel: parts.eventLabel,
        groupIndex: parts.groupIndex,
        handlerIndex: parts.handlerIndex,
        command,
        timeoutSec: options.timeoutSec,
        statusMessage: getCodexManagedHookStatusMessage(command)
      }
      const recognizedHashes = new Set([
        computeTrustedHash(expectedEntry),
        computeTrustedHash({ ...expectedEntry, timeoutSec: undefined })
      ])
      addLedgerRecognizedHashes(recognizedHashes, ledgerHomes, key, expectedEntry)
      if (state.trustedHash && recognizedHashes.has(state.trustedHash)) {
        ownedKeys.push(key)
      }
    }
    return removeHookTrustContent(content, ownedKeys)
  })
}

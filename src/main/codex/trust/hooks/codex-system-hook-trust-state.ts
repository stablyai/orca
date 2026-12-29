import type { CodexEventLabel, CodexHookTrustState } from '../toml/config-toml-trust'
import {
  codexTrustSourcePathsEqual as codexHookSourcePathsEqual,
  computeCodexTrustKey as computeTrustKey,
  computeCodexTrustedHash as computeTrustedHash,
  normalizeCodexTrustSourcePath as normalizeCodexHookSourcePath,
  parseCodexTrustKey as parseTrustKey
} from '../identity/codex-trust-identity'
import type { CodexUserHookEntry } from '../../hooks/definitions/codex-hook-identity'

export type TrustedSystemHookSignatureState = {
  enabled: boolean
  trustedHash: string
}

export function resolveTrustedSystemHookState(
  entry: CodexUserHookEntry,
  trustEntries: ReadonlyMap<string, CodexHookTrustState>,
  trustedHashesByEvent: ReadonlyMap<CodexEventLabel, Map<string, boolean>>
): TrustedSystemHookSignatureState | null {
  const state = trustEntries.get(computeTrustKey(entry))
  if (entry.command !== undefined) {
    const expectedHash = computeTrustedHash(entry)
    if (state?.trustedHash === expectedHash) {
      return { enabled: state.enabled !== false, trustedHash: expectedHash }
    }
    const reorderedEnabled = trustedHashesByEvent.get(entry.eventLabel)?.get(expectedHash)
    if (reorderedEnabled !== undefined) {
      return { enabled: reorderedEnabled, trustedHash: expectedHash }
    }
  }
  if (state?.trustedHash) {
    // #7110: preserve Codex's verbatim hash to avoid reapproval loops from recomputation.
    return { enabled: state.enabled !== false, trustedHash: state.trustedHash }
  }
  return null
}

export function getTrustedSystemHookHashesByEvent(
  systemConfigPath: string,
  trustEntries: ReadonlyMap<string, CodexHookTrustState>
): Map<CodexEventLabel, Map<string, boolean>> {
  const trustedHashesByEvent = new Map<CodexEventLabel, Map<string, boolean>>()
  const canonicalSystemConfigPath = normalizeCodexHookSourcePath(systemConfigPath)
  for (const [key, state] of trustEntries) {
    const parsed = parseTrustKey(key)
    if (!parsed || !state.trustedHash) {
      continue
    }
    if (!codexHookSourcePathsEqual(parsed.sourcePath, canonicalSystemConfigPath)) {
      continue
    }
    let hashes = trustedHashesByEvent.get(parsed.eventLabel)
    if (!hashes) {
      hashes = new Map()
      trustedHashesByEvent.set(parsed.eventLabel, hashes)
    }
    const enabled = state.enabled !== false
    // Content hashes preserve approval across positional-key changes after reordering.
    if (enabled || !hashes.has(state.trustedHash)) {
      hashes.set(state.trustedHash, enabled)
    }
  }
  return trustedHashesByEvent
}

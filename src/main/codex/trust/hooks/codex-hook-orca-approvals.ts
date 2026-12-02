import {
  MANAGED_HOOK_TIMEOUT_SECONDS,
  type HooksConfig
} from '../../../agent-hooks/installation/configuration/hook-config-schema'
import { readHooksJsonWithRawAsync } from '../../../agent-hooks/installation/configuration/hooks-json-read'
import type { CodexEventLabel, CodexHookTrustState } from '../toml/config-toml-trust'
import {
  computeCodexTrustKey as computeTrustKey,
  getExplicitHomeCodexHookSourcePathAsync
} from '../identity/codex-trust-identity'
import {
  CODEX_EVENTS,
  CODEX_EVENT_LABEL,
  computeOrcaCodexHookHashes,
  getCodexConfigTomlPath,
  getConfigPath
} from '../../hooks/definitions/codex-hook-definition'
import { readCodexHookTrustSnapshot } from '../toml/config-toml-hook-trust-async'
import { readEveryKnownCodexHookHashes } from './codex-hook-hash-lookup'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import { readLedgerOrcaHashes } from '../grants/codex-managed-trust-reconciliation'
import { getRealHomeHookKeySourcePathsAsync } from '../../hooks/reconciliation/codex-real-home-hooks-json'
import type { CodexHookHashes } from './codex-hook-trust-derivation'

export type CodexHookHome = {
  homePath: string
  hooksJsonPath: string
  tomlPath: string
  keySourcePaths: readonly [string, ...string[]]
}

export async function getManagedCodexHookHome(runtimeHomePath: string): Promise<CodexHookHome> {
  const hooksJsonPath = getConfigPath(runtimeHomePath)
  return {
    homePath: runtimeHomePath,
    hooksJsonPath,
    tomlPath: getCodexConfigTomlPath(runtimeHomePath),
    keySourcePaths: [await getExplicitHomeCodexHookSourcePathAsync(hooksJsonPath)]
  }
}

/** In-place homes keep user hooks and approvals in their original slots. */
export async function getInPlaceCodexHookHome(homePath: string): Promise<CodexHookHome> {
  const hooksJsonPath = getConfigPath(homePath)
  return {
    homePath,
    hooksJsonPath,
    tomlPath: getCodexConfigTomlPath(homePath),
    keySourcePaths: await getRealHomeHookKeySourcePathsAsync(hooksJsonPath)
  }
}

export function getRealHomeCodexHookHome(): Promise<CodexHookHome> {
  return getInPlaceCodexHookHome(getSystemCodexHomePath())
}

type CodexEventName = (typeof CODEX_EVENTS)[number]
type OrcaEntrySlot = { groupIndex: number; handlerIndex: number }
type OrcaEntryApproval = CodexHookTrustState & { key: string; trustedHash: string }

export function findOrcaEntrySlots(
  hooks: HooksConfig['hooks'],
  command: string
): Map<CodexEventName, OrcaEntrySlot> {
  return new Map(
    CODEX_EVENTS.flatMap((eventName) => {
      const definitions = Array.isArray(hooks?.[eventName]) ? hooks[eventName] : []
      const slot = definitions.flatMap((definition, groupIndex) =>
        (definition.hooks ?? []).flatMap((hook, handlerIndex) =>
          hook.command === command ? [{ groupIndex, handlerIndex }] : []
        )
      )[0]
      return slot ? [[eventName, slot] as const] : []
    })
  )
}

/** Include approvals under every source-path spelling Codex uses. */
export function approvalsAtOrcaEntries(
  trustStates: ReadonlyMap<string, CodexHookTrustState>,
  slots: ReadonlyMap<CodexEventName, OrcaEntrySlot>,
  keySourcePaths: readonly string[],
  command: string
): Map<CodexEventLabel, OrcaEntryApproval[]> {
  return new Map(
    [...slots].map(([eventName, slot]) => {
      const eventLabel = CODEX_EVENT_LABEL[eventName]
      const approvals = keySourcePaths.flatMap((sourcePath) => {
        const key = computeTrustKey({ sourcePath, eventLabel, command, ...slot })
        const state = trustStates.get(key)
        return state?.trustedHash ? [{ ...state, key, trustedHash: state.trustedHash }] : []
      })
      return [eventLabel, approvals]
    })
  )
}

// Positional keys may hold removed user hooks' approvals; only recognize known Orca hashes.
export async function readKnownOrcaHashes(
  home: CodexHookHome,
  command: string,
  everyKnown?: CodexHookHashes[]
): Promise<CodexHookHashes[]> {
  return [
    computeOrcaCodexHookHashes(command),
    ...(everyKnown ?? (await readEveryKnownCodexHookHashes())),
    ...(await readLedgerOrcaHashes(home.homePath, command, MANAGED_HOOK_TIMEOUT_SECONDS))
  ]
}

export function isKnownOrcaHash(
  knownOrcaHashes: readonly CodexHookHashes[],
  eventLabel: CodexEventLabel,
  trustedHash: string | undefined
): boolean {
  return (
    trustedHash !== undefined &&
    knownOrcaHashes.some((hashes) => hashes[eventLabel] === trustedHash)
  )
}

/** Until Codex answers, prefer existing known approvals over local hashes. */
export async function readStopgapOrcaHashes(
  home: CodexHookHome,
  command: string
): Promise<CodexHookHashes> {
  let trustStates: ReadonlyMap<string, CodexHookTrustState>
  try {
    trustStates = (await readCodexHookTrustSnapshot(home.tomlPath)).entries()
  } catch {
    trustStates = new Map()
  }
  return findStopgapOrcaHashes({
    trustStates,
    hooks: (await readHooksJsonWithRawAsync(home.hooksJsonPath)).config?.hooks,
    keySourcePaths: home.keySourcePaths,
    command,
    knownOrcaHashes: await readKnownOrcaHashes(home, command)
  })
}

export function findStopgapOrcaHashes(found: {
  trustStates: ReadonlyMap<string, CodexHookTrustState>
  hooks: HooksConfig['hooks']
  keySourcePaths: readonly string[]
  command: string
  knownOrcaHashes: readonly CodexHookHashes[]
}): CodexHookHashes {
  const slots = findOrcaEntrySlots(found.hooks, found.command)
  const approvals = approvalsAtOrcaEntries(
    found.trustStates,
    slots,
    found.keySourcePaths,
    found.command
  )
  return {
    ...computeOrcaCodexHookHashes(found.command),
    ...Object.fromEntries(
      [...approvals].flatMap(([eventLabel, held]) => {
        // Codex hashes content, so a known hash survives position changes.
        const approval = held.find(({ trustedHash }) =>
          isKnownOrcaHash(found.knownOrcaHashes, eventLabel, trustedHash)
        )
        return approval ? [[eventLabel, approval.trustedHash]] : []
      })
    )
  }
}

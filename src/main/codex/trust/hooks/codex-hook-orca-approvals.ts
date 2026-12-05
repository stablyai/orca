import { readFile } from 'node:fs/promises'
import {
  MANAGED_HOOK_TIMEOUT_SECONDS,
  type HooksConfig
} from '../../../agent-hooks/installation/configuration/hook-config-schema'
import {
  parseHooksJsonText,
  readHooksJson
} from '../../../agent-hooks/installation/configuration/hooks-json-read'
import {
  readHookTrustEntries,
  stripLeadingBom,
  type CodexEventLabel,
  type CodexHookTrustState
} from '../toml/config-toml-trust'
import { findAllHookTrustBlocks } from '../toml/config-toml-hook-trust-blocks'
import {
  CodexHookTrustEntryMap,
  readHookTrustContent as readHookTrustEntriesFromContent
} from '../toml/config-toml-hook-trust-read'
import {
  computeCodexTrustKey as computeTrustKey,
  getExplicitHomeCodexHookSourcePath as getCodexExplicitHomeHookSourcePath
} from '../identity/codex-trust-identity'
import {
  CODEX_EVENTS,
  CODEX_EVENT_LABEL,
  computeOrcaCodexHookHashes,
  getCodexConfigTomlPath,
  getConfigPath,
  getSystemCodexConfigTomlPath
} from '../../hooks/definitions/codex-hook-definition'
import {
  readEveryKnownCodexHookHashes,
  readEveryKnownCodexHookHashesAsync
} from './codex-hook-hash-lookup'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import {
  readLedgerOrcaHashes,
  readLedgerOrcaHashesAsync
} from '../grants/codex-managed-trust-reconciliation'
import {
  getRealHomeHookKeySourcePaths,
  getRealHomeHooksJsonPath
} from '../../hooks/reconciliation/codex-real-home-hooks-json'
import type { CodexHookHashes } from './codex-hook-trust-derivation'

export type CodexHookHome = {
  homePath: string
  hooksJsonPath: string
  tomlPath: string
  keySourcePaths: readonly [string, ...string[]]
}

export function getManagedCodexHookHome(runtimeHomePath: string): CodexHookHome {
  const hooksJsonPath = getConfigPath(runtimeHomePath)
  return {
    homePath: runtimeHomePath,
    hooksJsonPath,
    tomlPath: getCodexConfigTomlPath(runtimeHomePath),
    keySourcePaths: [getCodexExplicitHomeHookSourcePath(hooksJsonPath)]
  }
}

/** In-place homes keep user hooks and approvals in their original slots. */
export function getInPlaceCodexHookHome(homePath: string): CodexHookHome {
  const hooksJsonPath = getConfigPath(homePath)
  return {
    homePath,
    hooksJsonPath,
    tomlPath: getCodexConfigTomlPath(homePath),
    keySourcePaths: getRealHomeHookKeySourcePaths(hooksJsonPath)
  }
}

export function getRealHomeCodexHookHome(): CodexHookHome {
  return {
    homePath: getSystemCodexHomePath(),
    hooksJsonPath: getRealHomeHooksJsonPath(),
    tomlPath: getSystemCodexConfigTomlPath(),
    keySourcePaths: getRealHomeHookKeySourcePaths()
  }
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
export function readKnownOrcaHashes(home: CodexHookHome, command: string): CodexHookHashes[] {
  return [
    computeOrcaCodexHookHashes(command),
    ...readEveryKnownCodexHookHashes(),
    ...readLedgerOrcaHashes(home.homePath, command, MANAGED_HOOK_TIMEOUT_SECONDS)
  ]
}

export async function readKnownOrcaHashesAsync(
  home: CodexHookHome,
  command: string
): Promise<CodexHookHashes[]> {
  const [known, ledger] = await Promise.all([
    readEveryKnownCodexHookHashesAsync(),
    readLedgerOrcaHashesAsync(home.homePath, command, MANAGED_HOOK_TIMEOUT_SECONDS)
  ])
  return [computeOrcaCodexHookHashes(command), ...known, ...ledger]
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
export function readStopgapOrcaHashes(home: CodexHookHome, command: string): CodexHookHashes {
  let trustStates: ReadonlyMap<string, CodexHookTrustState>
  try {
    trustStates = readHookTrustEntries(home.tomlPath)
  } catch {
    trustStates = new Map()
  }
  return findStopgapOrcaHashes({
    trustStates,
    hooks: readHooksJson(home.hooksJsonPath)?.hooks,
    keySourcePaths: home.keySourcePaths,
    command,
    knownOrcaHashes: readKnownOrcaHashes(home, command)
  })
}

export async function readStopgapOrcaHashesAsync(
  home: CodexHookHome,
  command: string
): Promise<CodexHookHashes> {
  const [trustStates, hooks, knownOrcaHashes] = await Promise.all([
    readFile(home.tomlPath, 'utf-8')
      .then((raw): ReadonlyMap<string, CodexHookTrustState> => {
        const content = stripLeadingBom(raw)
        return content
          ? readHookTrustEntriesFromContent(content, findAllHookTrustBlocks(content))
          : new CodexHookTrustEntryMap()
      })
      .catch(() => new Map<string, CodexHookTrustState>()),
    readFile(home.hooksJsonPath, 'utf-8')
      .then((raw) => parseHooksJsonText(raw)?.hooks)
      .catch(() => undefined),
    readKnownOrcaHashesAsync(home, command)
  ])
  return findStopgapOrcaHashes({
    trustStates,
    hooks,
    keySourcePaths: home.keySourcePaths,
    command,
    knownOrcaHashes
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

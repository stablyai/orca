import { join } from 'node:path'
import {
  combineAgentHookFootprints,
  readAgentHookFootprintFile,
  type AgentHookFootprint
} from '../../../agent-hooks/installation/agent-hook-footprint-file'
import {
  inspectHookEventRegistrations,
  readHookJsonFootprint
} from '../../../agent-hooks/installation/agent-hook-registration-footprint'
import {
  createManagedCommandMatcher,
  type ManagedCommandPredicate
} from '../../../agent-hooks/installation/commands/managed-hook-command-matching'
import { isLoadableToml } from '../../../agent-hooks/installation/configuration/loadable-toml'
import { MANAGED_HOOK_TIMEOUT_SECONDS } from '../../../agent-hooks/installation/configuration/hook-config-schema'
import { buildCodexHookCommand } from '../definitions/codex-hook-command-form'
import {
  CODEX_MANAGED_EVENT_LABELS,
  getManagedScriptPath
} from '../definitions/codex-hook-definition'
import { getCodexManagedScriptFileName } from '../definitions/codex-hook-identity'
import { readHookTrustContent } from '../../trust/toml/config-toml-hook-trust-read'
import {
  codexTrustSourcePathsEqual,
  parseCodexTrustKey
} from '../../trust/identity/codex-trust-identity'
import {
  getCodexHookTrustMemoPath,
  readMemoizedCodexHookHashesFromContent
} from '../../trust/hooks/codex-hook-trust-memo'
import { getCodexManagedHookTrustEntryKeys } from '../../trust/grants/codex-managed-trust-reconciliation'
import {
  getCodexTrustGrantLedgerPath,
  readCodexTrustGrantLedgerHomesFromContent,
  type CodexTrustGrantLedgerHome
} from '../../trust/grants/codex-trust-grant-ledger'
import type { CodexHookHashes } from '../../trust/hooks/codex-hook-trust-derivation'
import { getRealHomeHookKeySourcePaths } from './codex-real-home-hooks-json'
import {
  getLegacyCodexProfileTomlPath,
  findLegacyManagedProfileBlocks
} from './codex-hook-legacy-cleanup'
import { isRetiredCodexHookCommand } from './codex-hook-retired-commands'

const currentCommand = createManagedCommandMatcher(getCodexManagedScriptFileName())
const codexCommand: ManagedCommandPredicate = Object.assign(
  (command: string | undefined) =>
    currentCommand(command) || (typeof command === 'string' && isRetiredCodexHookCommand(command)),
  { execForm: currentCommand.execForm }
)

type CodexFootprintTrust = {
  memoized: readonly CodexHookHashes[]
  ledgerForHome: (home: string) => CodexTrustGrantLedgerHome | null
}

function readCodexFootprintTrust(): CodexFootprintTrust {
  const proof: CodexFootprintTrust = { memoized: [], ledgerForHome: () => null }
  readAgentHookFootprintFile(getCodexHookTrustMemoPath(), (content) => {
    proof.memoized = readMemoizedCodexHookHashesFromContent(content)
    return 'absent'
  })
  readAgentHookFootprintFile(getCodexTrustGrantLedgerPath(), (content) => {
    proof.ledgerForHome = readCodexTrustGrantLedgerHomesFromContent(content)
    return 'absent'
  })
  return proof
}

export function createCodexHookFootprintReader() {
  let proof: CodexFootprintTrust | undefined
  return (home: string): AgentHookFootprint =>
    readCodexHomeHookFootprint(home, () => (proof ??= readCodexFootprintTrust()))
}

function readCodexHomeHookFootprint(
  home: string,
  readProof: () => CodexFootprintTrust
): AgentHookFootprint {
  const hookPath = join(home, 'hooks.json')
  const registration = readHookJsonFootprint(hookPath, ({ hooks }) =>
    inspectHookEventRegistrations(hooks, codexCommand)
  )
  if (registration === 'present') {
    return registration
  }
  const trust = readAgentHookFootprintFile(join(home, 'config.toml'), (content) => {
    const states = readHookTrustContent(content)
    if (states.size === 0) {
      return isLoadableToml(content) ? 'absent' : 'unknown'
    }
    const sourcePaths = getRealHomeHookKeySourcePaths(hookPath)
    const proof = readProof()
    const owned = getCodexManagedHookTrustEntryKeys(
      states,
      {
        runtimeHomePath: home,
        sourcePaths,
        command: buildCodexHookCommand(getManagedScriptPath()),
        managedEventLabels: CODEX_MANAGED_EVENT_LABELS,
        timeoutSec: MANAGED_HOOK_TIMEOUT_SECONDS,
        codexHashes: proof.memoized
      },
      proof.ledgerForHome(home)
    )
    if (owned.length > 0) {
      return 'present'
    }
    for (const key of states.keys()) {
      const position = parseCodexTrustKey(key)
      if (
        position &&
        CODEX_MANAGED_EVENT_LABELS.has(position.eventLabel) &&
        sourcePaths.some((source) => codexTrustSourcePathsEqual(source, position.sourcePath))
      ) {
        // An unresolved position under this home's hook file may have belonged to Orca.
        return 'unknown'
      }
    }
    return isLoadableToml(content) ? 'absent' : 'unknown'
  })
  const profile = readAgentHookFootprintFile(getLegacyCodexProfileTomlPath(home), (content) => {
    return findLegacyManagedProfileBlocks(content).length > 0
      ? 'present'
      : isLoadableToml(content)
        ? 'absent'
        : 'unknown'
  })
  return combineAgentHookFootprints([registration, trust, profile])
}

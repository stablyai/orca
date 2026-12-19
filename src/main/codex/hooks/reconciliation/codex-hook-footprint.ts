import { join } from 'node:path'
import { parse as parseToml } from 'smol-toml'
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
import { isPlainObject } from '../../../agent-hooks/installation/configuration/hooks-json-read'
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
  hasCodexHookTrustMemoRecordsStrict
} from '../../trust/hooks/codex-hook-trust-memo'
import { getCodexManagedHookTrustEntryKeys } from '../../trust/grants/codex-managed-trust-reconciliation'
import {
  getCodexTrustGrantLedgerPath,
  hasCodexTrustGrantLedgerRecordsStrict
} from '../../trust/grants/codex-trust-grant-ledger'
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

export function readCodexTrustRecordsFootprint(): AgentHookFootprint {
  const memo = readHookJsonFootprint(getCodexHookTrustMemoPath(), (parsed) => {
    const hasRecords = hasCodexHookTrustMemoRecordsStrict(parsed)
    return hasRecords === null ? 'unknown' : hasRecords ? 'present' : 'absent'
  })
  if (memo === 'present') {
    return memo
  }
  const ledger = readHookJsonFootprint(getCodexTrustGrantLedgerPath(), (parsed) => {
    const hasRecords = hasCodexTrustGrantLedgerRecordsStrict(parsed)
    return hasRecords === null ? 'unknown' : hasRecords ? 'present' : 'absent'
  })
  return combineAgentHookFootprints([memo, ledger])
}

function hasValidCodexHookTrustShape(content: string): boolean {
  let parsed: unknown
  try {
    parsed = parseToml(content)
  } catch {
    return false
  }
  if (!isPlainObject(parsed)) {
    return false
  }
  if (parsed.hooks === undefined) {
    return true
  }
  if (!isPlainObject(parsed.hooks)) {
    return false
  }
  if (parsed.hooks.state === undefined) {
    return true
  }
  if (!isPlainObject(parsed.hooks.state)) {
    return false
  }
  return Object.entries(parsed.hooks.state).every(
    ([key, entry]) =>
      parseCodexTrustKey(key) !== null &&
      isPlainObject(entry) &&
      (entry.trusted_hash === undefined || typeof entry.trusted_hash === 'string') &&
      (entry.enabled === undefined || typeof entry.enabled === 'boolean')
  )
}

export function createCodexHookFootprintReader() {
  let trustRecords: AgentHookFootprint | undefined
  return (home: string): AgentHookFootprint =>
    readCodexHomeHookFootprint(home, () => (trustRecords ??= readCodexTrustRecordsFootprint()))
}

function readCodexHomeHookFootprint(
  home: string,
  readTrustRecords: () => AgentHookFootprint
): AgentHookFootprint {
  const hookPath = join(home, 'hooks.json')
  const registration = readHookJsonFootprint(hookPath, ({ hooks }) =>
    inspectHookEventRegistrations(hooks, codexCommand)
  )
  if (registration === 'present') {
    return registration
  }
  const records = readTrustRecords()
  if (records === 'present') {
    return records
  }
  const trust = readAgentHookFootprintFile(join(home, 'config.toml'), (content) => {
    const states = readHookTrustContent(content)
    if (states.size > 0) {
      const sourcePaths = getRealHomeHookKeySourcePaths(hookPath)
      const owned = getCodexManagedHookTrustEntryKeys(
        states,
        {
          runtimeHomePath: home,
          sourcePaths,
          command: buildCodexHookCommand(getManagedScriptPath()),
          managedEventLabels: CODEX_MANAGED_EVENT_LABELS,
          timeoutSec: MANAGED_HOOK_TIMEOUT_SECONDS,
          codexHashes: []
        },
        null
      )
      if (owned.length > 0) {
        return 'present'
      }
      for (const key of states.keys()) {
        const position = parseCodexTrustKey(key)
        if (
          !position ||
          (CODEX_MANAGED_EVENT_LABELS.has(position.eventLabel) &&
            sourcePaths.some((source) => codexTrustSourcePathsEqual(source, position.sourcePath)))
        ) {
          // An unparseable key or unresolved position under this home's hook file may have belonged to Orca.
          return 'unknown'
        }
      }
    }
    return hasValidCodexHookTrustShape(content) ? 'absent' : 'unknown'
  })
  const profile = readAgentHookFootprintFile(getLegacyCodexProfileTomlPath(home), (content) => {
    return findLegacyManagedProfileBlocks(content).length > 0
      ? 'present'
      : isLoadableToml(content)
        ? 'absent'
        : 'unknown'
  })
  return combineAgentHookFootprints([registration, records, trust, profile])
}

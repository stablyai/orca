import { existsSync, readFileSync } from 'node:fs'
import type {
  AgentHookInstallState,
  AgentHookInstallStatus
} from '#shared/agent-hook-listener/configuration/agent-hook-types'
import { errorMessage } from '#shared/errors/error-message'
import type { HooksConfig } from '../../../agent-hooks/installation/configuration/hook-config-schema'

import {
  readHooksJson,
  hooksJsonErrorStatus,
  readHooksJsonWithRaw
} from '../../../agent-hooks/installation/configuration/hooks-json-read'
import {
  assertLoadableHookTrustConfig,
  isCodexConfigTomlRefusedError,
  readHookTrustEntries,
  readHookTrustKeySpellings,
  type CodexHookTrustState,
  type CodexTrustEntry
} from '../../trust/toml/config-toml-trust'
import { upsertHookTrustContent as upsertHookTrustEntriesInContent } from '../../trust/toml/config-toml-hook-trust-edit'
import {
  buildCodexManagedHook,
  CODEX_EVENTS,
  CODEX_EVENT_LABEL,
  computeOrcaCodexHookHashes,
  getManagedScriptPath
} from '../definitions/codex-hook-definition'
import { createCodexHookTrustEntry } from '../definitions/codex-hook-identity'
import { withCodexNullHookEntry } from '../definitions/codex-hooks-json-null-entry'
import { computeCodexTrustedHash } from '../../trust/identity/codex-trust-identity'
import { buildCodexHookCommand as getManagedCommand } from '../definitions/codex-hook-command-form'
import {
  approvalsAtOrcaEntries,
  findOrcaEntrySlots,
  getManagedCodexHookHome,
  isKnownOrcaHash,
  readKnownOrcaHashes,
  getRealHomeCodexHookHome,
  type CodexHookHome
} from '../../trust/hooks/codex-hook-orca-approvals'
import type { CodexHookAnswer } from '../../trust/hooks/codex-hook-trust-derivation'
import { readKnownCodexHookAnswer } from '../../trust/hooks/codex-hook-hash-lookup'
import { resolveCodexHookStatusHome } from './codex-hook-reconcile'
import {
  getRealHomeHooksJsonPath,
  readRealHomeHooksFileProblem
} from './codex-real-home-hooks-json'

/** Default to the next native pane's home, or ~/.codex outside the app. */
export function readCurrentCodexHookStatus(
  runtimeHomePath?: string,
  repairedHome?: ReturnType<typeof resolveCodexHookStatusHome>
): AgentHookInstallStatus {
  const answer = readKnownCodexHookAnswer()
  if (runtimeHomePath !== undefined) {
    return readCodexHookHomeStatus(runtimeHomePath, answer)
  }
  const home = repairedHome ?? resolveCodexHookStatusHome()
  if (home.kind === 'unknown') {
    return {
      agent: 'codex',
      state: 'error',
      configPath: getRealHomeHooksJsonPath(),
      managedHooksPresent: false,
      detail: "The selected Codex account's home is not available yet"
    }
  }
  if (home.kind === 'real') {
    return readRealHomeCodexHookStatus(answer)
  }
  return readCodexHookHomeStatus(home.path, answer)
}

export function readCodexHookHomeStatus(
  runtimeHomePath: string,
  answer: CodexHookAnswer | null
): AgentHookInstallStatus {
  return readHomeStatus(getManagedCodexHookHome(runtimeHomePath), answer).status
}

function readRealHomeCodexHookStatus(answer: CodexHookAnswer | null): AgentHookInstallStatus {
  const home = getRealHomeCodexHookHome()
  const problem = readRealHomeHooksFileProblem()
  if (problem) {
    return {
      agent: 'codex',
      state: 'error',
      configPath: home.hooksJsonPath,
      managedHooksPresent: false,
      detail: problem.detail,
      failureKind: problem.unparsable ? 'parse' : 'read'
    }
  }
  const { status, hooks } = readHomeStatus(home, answer)
  if (status.state === 'installed' || status.state === 'error' || status.failureKind === 'read') {
    return status
  }
  const inline = describeInlineApprovals(home, hooks, answer)
  return inline ? { ...status, detail: inline } : status
}

const describeChangedEvents = (events: readonly string[]): string =>
  `Managed hook differs from Orca's for events: ${events.join(', ')}`

/** Events whose hook on disk Codex would hash differently from the one Orca writes. */
function findChangedOrcaEvents(
  hooks: HooksConfig['hooks'],
  slots: ReturnType<typeof findOrcaEntrySlots>,
  command: string
): string[] {
  const orcaHashes = computeOrcaCodexHookHashes(command)
  return [...slots].flatMap(([eventName, { groupIndex, handlerIndex }]) => {
    const definition = hooks?.[eventName]?.[groupIndex]
    const hook = definition?.hooks?.[handlerIndex]
    const entry =
      definition &&
      hook &&
      createCodexHookTrustEntry('', eventName, groupIndex, handlerIndex, definition, hook)
    return entry && computeCodexTrustedHash(entry) === orcaHashes[CODEX_EVENT_LABEL[eventName]]
      ? []
      : [eventName]
  })
}

function readHomeStatus(
  home: CodexHookHome,
  answer: CodexHookAnswer | null
): { status: AgentHookInstallStatus; hooks: HooksConfig['hooks'] } {
  const source = readHooksJsonWithRaw(home.hooksJsonPath)
  return { status: describeHomeStatus(home, source, answer), hooks: source.config?.hooks }
}

function describeHomeStatus(
  home: CodexHookHome,
  { config, unparsable }: ReturnType<typeof readHooksJsonWithRaw>,
  answer: CodexHookAnswer | null
): AgentHookInstallStatus {
  const configPath = home.hooksJsonPath
  const command = getManagedCommand(getManagedScriptPath())
  const plainStatus = (
    state: AgentHookInstallState,
    managedHooksPresent: boolean,
    detail: string | null
  ): AgentHookInstallStatus => ({ agent: 'codex', state, configPath, managedHooksPresent, detail })
  const status = (...args: Parameters<typeof plainStatus>): AgentHookInstallStatus =>
    withCodexNullHookEntry(
      plainStatus(...args),
      config?.hooks,
      (path) => readHooksJson(path)?.hooks
    )
  if (!config) {
    return hooksJsonErrorStatus('codex', configPath, 'Could not parse Codex hooks.json', unparsable)
  }
  const slots = findOrcaEntrySlots(config.hooks, command)
  const changed = findChangedOrcaEvents(config.hooks, slots, command)
  // Distinguish unreadable config from absence, which reads as an empty map.
  let trustStates: ReadonlyMap<string, CodexHookTrustState>
  let spelled: (key: string) => boolean = () => false
  let trustReadError: string | null = null
  try {
    trustStates = readHookTrustEntries(home.tomlPath)
    spelled = readHookTrustKeySpellings(home.tomlPath)
  } catch (error) {
    trustStates = new Map()
    trustReadError = errorMessage(error)
  }
  // Windows Codex ignores approvals kept only under the forward-slash key.
  const approvals = new Map(
    [...approvalsAtOrcaEntries(trustStates, slots, home.keySourcePaths)].map(
      ([eventLabel, held]) => [eventLabel, held.filter((approval) => spelled(approval.key))]
    )
  )
  if (answer?.kind !== 'hashes') {
    const reason = answer?.failure ?? 'Orca has not asked Codex yet'
    if (answer?.kind === 'refused') {
      const refused =
        slots.size === 0
          ? plainStatus('not_installed', false, reason)
          : plainStatus('partial', true, `Orca's hook entry is installed, but ${reason}`)
      return { ...refused, failureKind: 'version' }
    }
    if (slots.size === 0) {
      return status('not_installed', false, reason)
    }
    if (changed.length > 0) {
      return status('partial', true, `${describeChangedEvents(changed)} (${reason})`)
    }
    // Known or local approvals may stand until Codex answers.
    const known = readKnownOrcaHashes(home, command)
    const approved =
      trustReadError === null &&
      [...approvals].every(([eventLabel, held]) =>
        held.some(
          (approval) =>
            approval.enabled !== false && isKnownOrcaHash(known, eventLabel, approval.trustedHash)
        )
      )
    return approved
      ? status('installed', true, `Approved by Orca; not yet confirmed by Codex (${reason})`)
      : status('partial', true, `Orca's hook entry is not approved yet (${reason})`)
  }
  const listedEvents = CODEX_EVENTS.filter(
    (eventName) => answer.hashes[CODEX_EVENT_LABEL[eventName]] !== undefined
  )
  const missing: string[] = []
  const unapproved: string[] = []
  for (const eventName of listedEvents) {
    const label = CODEX_EVENT_LABEL[eventName]
    const hash = answer.hashes[label]
    if (!slots.has(eventName)) {
      missing.push(eventName)
      continue
    }
    // Hashless listings run without approval on older Codex.
    if (hash === null) {
      continue
    }
    const approved = approvals
      .get(label)
      ?.some((approval) => approval.trustedHash === hash && approval.enabled !== false)
    if (trustReadError === null && !approved) {
      unapproved.push(eventName)
    }
  }
  if (missing.length === listedEvents.length) {
    return status(
      'not_installed',
      false,
      trustReadError && `Trust entries unverifiable: ${trustReadError}`
    )
  }
  const changedListed = listedEvents.filter((eventName) => changed.includes(eventName))
  const parts = [
    missing.length > 0 ? `Managed hook missing for events: ${missing.join(', ')}` : null,
    changedListed.length > 0 ? describeChangedEvents(changedListed) : null,
    trustReadError !== null
      ? `Trust entries unverifiable: ${trustReadError}`
      : unapproved.length > 0
        ? `Approval missing, stale or disabled for events: ${unapproved.join(', ')}`
        : null
  ].filter((part): part is string => part !== null)
  return parts.length === 0
    ? status('installed', true, null)
    : status('partial', true, parts.join('; '))
}

// Appending approval tables to inline config would make Codex refuse the file.
function describeInlineApprovals(
  home: CodexHookHome,
  hooks: HooksConfig['hooks'],
  answer: CodexHookAnswer | null
): string | null {
  if (!existsSync(home.tomlPath)) {
    return null
  }
  const command = getManagedCommand(getManagedScriptPath())
  const slots = findOrcaEntrySlots(hooks, command)
  const probes: CodexTrustEntry[] = CODEX_EVENTS.flatMap((eventName) => {
    const label = CODEX_EVENT_LABEL[eventName]
    const hook = buildCodexManagedHook(command, eventName)
    const hash = answer?.kind === 'hashes' ? answer.hashes[label] : 'probe'
    const definitions = hooks?.[eventName]
    const slot = slots.get(eventName) ?? {
      groupIndex: Array.isArray(definitions) ? definitions.length : 0,
      handlerIndex: 0
    }
    return typeof hash === 'string'
      ? [
          {
            sourcePath: home.keySourcePaths[0],
            eventLabel: label,
            command,
            timeoutSec: hook.timeout,
            statusMessage: hook.statusMessage,
            trustedHash: hash,
            enabled: true,
            ...slot
          }
        ]
      : []
  })
  try {
    const previous = readFileSync(home.tomlPath, 'utf-8')
    assertLoadableHookTrustConfig(
      home.tomlPath,
      previous,
      upsertHookTrustEntriesInContent(previous, probes)
    )
    return null
  } catch (error) {
    return isCodexConfigTomlRefusedError(error)
      ? `${home.tomlPath} keeps hook approvals inline, so Orca cannot add its own there; Orca shows no status for ~/.codex until they are tables`
      : null
  }
}

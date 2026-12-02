import { readRawTextFile } from '../../../filesystem/atomic-text-write-async'
import { readCodexHookTrustSnapshot } from '../../trust/toml/config-toml-hook-trust-async'
import type {
  AgentHookInstallState,
  AgentHookInstallStatus
} from '../../../../shared/agent-hook-listener/configuration/agent-hook-types'

import { readHooksJsonWithRawAsync } from '../../../agent-hooks/installation/configuration/hooks-json-read'
import {
  assertLoadableHookTrustConfig,
  isCodexConfigTomlRefusedError,
  type CodexHookTrustState,
  type CodexTrustEntry
} from '../../trust/toml/config-toml-trust'
import { upsertHookTrustContent as upsertHookTrustEntriesInContent } from '../../trust/toml/config-toml-hook-trust-edit'
import {
  buildCodexManagedHook,
  CODEX_EVENTS,
  CODEX_EVENT_LABEL,
  getManagedScriptPath
} from '../definitions/codex-hook-definition'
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
import type {
  CodexHookAnswer,
  CodexHookHashes
} from '../../trust/hooks/codex-hook-trust-derivation'
import {
  readAnsweredCodexHookHashes,
  readKnownCodexHookAnswer
} from '../../trust/hooks/codex-hook-hash-lookup'
import { resolveCodexHookStatusHome } from './codex-hook-reconcile'
import {
  getRealHomeHooksJsonPath,
  readRealHomeHooksFileProblem
} from './codex-real-home-hooks-json'

/** What only main knows for a status read; the file reads that remain can run on a worker. */
export type CodexHookStatusTarget = {
  home: { kind: 'real' } | { kind: 'managed'; path: string }
  answer: CodexHookAnswer | null
  /** Main's in-memory Codex answers; a worker has none of its own. */
  answeredHashes: CodexHookHashes[]
}

/** The selected home and Codex's answer from main's memory, or the status when the home is unknown. */
export async function prepareCodexHookStatus(): Promise<
  CodexHookStatusTarget | AgentHookInstallStatus
> {
  const answer = await readKnownCodexHookAnswer()
  const home = resolveCodexHookStatusHome()
  if (home.kind === 'unknown') {
    return {
      agent: 'codex',
      state: 'error',
      configPath: getRealHomeHooksJsonPath(),
      managedHooksPresent: false,
      detail: "The selected Codex account's home is not available yet"
    }
  }
  return { home, answer, answeredHashes: readAnsweredCodexHookHashes() }
}

/** Default to the next native pane's home, or ~/.codex outside the app. */
export async function readCurrentCodexHookStatus(
  runtimeHomePath?: string
): Promise<AgentHookInstallStatus> {
  if (runtimeHomePath !== undefined) {
    return readCodexHookHomeStatus(runtimeHomePath, await readKnownCodexHookAnswer())
  }
  const target = await prepareCodexHookStatus()
  if ('agent' in target) {
    return target
  }
  return target.home.kind === 'real'
    ? readRealHomeCodexHookStatus(target.answer)
    : readCodexHookHomeStatus(target.home.path, target.answer)
}

export async function readCodexHookHomeStatus(
  runtimeHomePath: string,
  answer: CodexHookAnswer | null,
  knownHashes?: CodexHookHashes[]
): Promise<AgentHookInstallStatus> {
  return readHomeStatus(await getManagedCodexHookHome(runtimeHomePath), answer, knownHashes)
}

export async function readRealHomeCodexHookStatus(
  answer: CodexHookAnswer | null,
  knownHashes?: CodexHookHashes[]
): Promise<AgentHookInstallStatus> {
  const home = await getRealHomeCodexHookHome()
  const problem = await readRealHomeHooksFileProblem()
  if (problem) {
    return {
      agent: 'codex',
      state: 'error',
      configPath: home.hooksJsonPath,
      managedHooksPresent: false,
      ...problem
    }
  }
  const status = await readHomeStatus(home, answer, knownHashes)
  if (status.state === 'installed' || status.state === 'error') {
    return status
  }
  const inline = await describeInlineApprovals(home, answer)
  return inline ? { ...status, detail: inline } : status
}

async function readHomeStatus(
  home: CodexHookHome,
  answer: CodexHookAnswer | null,
  knownHashes?: CodexHookHashes[]
): Promise<AgentHookInstallStatus> {
  const configPath = home.hooksJsonPath
  const command = getManagedCommand(getManagedScriptPath())
  const status = (
    state: AgentHookInstallState,
    managedHooksPresent: boolean,
    detail: string | null
  ): AgentHookInstallStatus => ({ agent: 'codex', state, configPath, managedHooksPresent, detail })
  const { config, failureKind } = await readHooksJsonWithRawAsync(configPath)
  if (!config) {
    return { ...status('error', false, 'Could not parse Codex hooks.json'), failureKind }
  }
  const slots = findOrcaEntrySlots(config.hooks, command)
  // Distinguish unreadable config from absence, which reads as an empty map.
  let trustStates: ReadonlyMap<string, CodexHookTrustState>
  let spelled: (key: string) => boolean = () => false
  let trustReadError: string | null = null
  try {
    const snapshot = await readCodexHookTrustSnapshot(home.tomlPath)
    trustStates = snapshot.entries()
    spelled = snapshot.spellings()
  } catch (error) {
    trustStates = new Map()
    trustReadError = error instanceof Error ? error.message : String(error)
  }
  // Windows Codex ignores approvals kept only under the forward-slash key.
  const approvals = new Map(
    [...approvalsAtOrcaEntries(trustStates, slots, home.keySourcePaths, command)].map(
      ([eventLabel, held]) => [eventLabel, held.filter((approval) => spelled(approval.key))]
    )
  )
  if (answer?.kind !== 'hashes') {
    const reason = answer?.failure ?? 'Orca has not asked Codex yet'
    if (slots.size === 0) {
      return status('not_installed', false, reason)
    }
    if (answer?.kind === 'refused') {
      return status('partial', true, `Orca's hook entry is installed, but ${reason}`)
    }
    // Known or local approvals may stand until Codex answers.
    const known = await readKnownOrcaHashes(home, command, knownHashes)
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
  const parts = [
    missing.length > 0 ? `Managed hook missing for events: ${missing.join(', ')}` : null,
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
async function describeInlineApprovals(
  home: CodexHookHome,
  answer: CodexHookAnswer | null
): Promise<string | null> {
  const previous = await readRawTextFile(home.tomlPath).catch(() => null)
  if (previous === null) {
    return null
  }
  const command = getManagedCommand(getManagedScriptPath())
  const hooks = (await readHooksJsonWithRawAsync(home.hooksJsonPath)).config?.hooks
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

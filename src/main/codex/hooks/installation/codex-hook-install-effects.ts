import { HOOK_PARENT_CAPTURE } from '../../../agent-hooks/installation/scripts/hook-process-capture'
import { isOrcaCodexHome } from '../../configuration/homes/codex-home-path-resolution'
import { mkdirSync } from 'node:fs'
import { fileErrorPath } from '../../../filesystem/file-write-error'
import type { AgentHookInstallStatus } from '#shared/agent-hook-listener/configuration/agent-hook-types'
import { errorMessage } from '#shared/errors/error-message'
import {
  createManagedCommandMatcher,
  removeManagedCommands
} from '../../../agent-hooks/installation/commands/managed-hook-command-matching'
import { writeManagedScript } from '../../../agent-hooks/installation/scripts/managed-hook-script-write'
import type { HookDefinition } from '../../../agent-hooks/installation/configuration/hook-config-schema'
import {
  hooksJsonErrorStatus,
  readHooksJsonWithRaw
} from '../../../agent-hooks/installation/configuration/hooks-json-read'
import { syncSystemConfigIntoManagedCodexHome } from '../../configuration/settings/codex-config-mirror'
import {
  upsertHookTrustEntries,
  type CodexHookTrustWrite,
  type CodexTrustEntry
} from '../../trust/toml/config-toml-trust'
import { getExplicitHomeCodexHookSourcePath as getCodexExplicitHomeHookSourcePath } from '../../trust/identity/codex-trust-identity'
import {
  CODEX_EVENTS,
  CODEX_EVENT_LABEL,
  buildCodexManagedHook,
  getCodexConfigTomlPath,
  getConfigPath,
  getManagedScriptPath,
  writeCodexHooksJson
} from '../definitions/codex-hook-definition'
import { buildCodexHookCommand as getManagedCommand } from '../definitions/codex-hook-command-form'
import { getCodexManagedScriptFileName } from '../definitions/codex-hook-identity'
import { getManagedScript } from '../definitions/codex-hook-script'
import type { CodexHookHashes } from '../../trust/hooks/codex-hook-trust-derivation'
import { writeCodexHookApprovalsBeforeEntries } from '../../trust/hooks/codex-hook-approval-first-write'
import { removeStaleRuntimeHookTrustEntries } from '../../trust/hooks/codex-hook-trust-cleanup'
import {
  invalidateCodexRuntimeHookTrustProvenance,
  promoteCodexRuntimeHookApprovalsToSystem,
  snapshotCodexRuntimeHookTrustProvenance
} from '../../trust/hooks/hook-trust-promotion'
import {
  getRuntimeHooksWithSystemUserHooks,
  moveMirroredRuntimeUserTrustAfterManagedStatusHook
} from '../../trust/hooks/codex-hook-user-mirroring'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'

export type CodexHookPassEffects =
  | { kind: 'status'; status: AgentHookInstallStatus; cleanupFirst?: boolean }
  | { kind: 'written'; complete: boolean }

/** An install pass's file effects, up to legacy cleanup; synchronous so it runs on the Codex trust worker. */
export function writeCodexHookInstallEffects(
  runtimeHomePath: string,
  hashes: CodexHookHashes
): CodexHookPassEffects {
  const configPath = getConfigPath(runtimeHomePath)
  const scriptPath = getManagedScriptPath()
  // Save in-Orca approvals before rewriting their runtime positions or cleaning stale trust.
  let complete = promoteCodexRuntimeHookApprovalsToSystem(runtimeHomePath)
  const { config, unparsable } = readHooksJsonWithRaw(configPath)
  if (!config) {
    return {
      kind: 'status',
      status: hooksJsonErrorStatus(
        'codex',
        configPath,
        'Could not parse Codex hooks.json',
        unparsable
      )
    }
  }

  // Match by filename to catch older builds' commands and relocated userData paths.
  const isManagedCommand = createManagedCommandMatcher(getCodexManagedScriptFileName())
  const command = getManagedCommand(scriptPath)
  const hookPlan = getRuntimeHooksWithSystemUserHooks(config.hooks, isManagedCommand, configPath)
  if (!hookPlan) {
    return {
      kind: 'status',
      status: {
        agent: 'codex',
        state: 'error',
        configPath,
        managedHooksPresent: false,
        detail: 'Could not read system Codex hooks.json'
      }
    }
  }
  const nextHooks = hookPlan.hooks
  const managedEvents = new Set<string>(CODEX_EVENTS)

  // Remove subscriptions to retired events so stale hooks stop firing after upgrades.
  for (const [eventName, definitions] of Object.entries(nextHooks)) {
    if (managedEvents.has(eventName)) {
      continue
    }
    if (!Array.isArray(definitions)) {
      continue
    }
    const cleaned = removeManagedCommands(definitions, isManagedCommand)
    if (cleaned.length === 0) {
      delete nextHooks[eventName]
    } else {
      nextHooks[eventName] = cleaned
    }
  }

  const listedLabels = new Set(
    CODEX_EVENTS.map((eventName) => CODEX_EVENT_LABEL[eventName]).filter(
      (label) => hashes[label] !== undefined
    )
  )
  const mirroredUserTrustEntries = moveMirroredRuntimeUserTrustAfterManagedStatusHook(
    hookPlan.trustEntries,
    listedLabels
  )
  // The enabled state goes in the first write so an interrupted pass never leaves a disable enabled.
  const mirroredTrustEntries: CodexHookTrustWrite[] = mirroredUserTrustEntries.map(
    ({ entry, enabled }) => ({ ...entry, enabled })
  )
  const managedTrustEntries: CodexTrustEntry[] = []
  const trustSourcePath = getCodexExplicitHomeHookSourcePath(configPath)
  for (const eventName of CODEX_EVENTS) {
    const current = Array.isArray(nextHooks[eventName]) ? nextHooks[eventName] : []
    const cleaned = removeManagedCommands(current, isManagedCommand)
    const trustedHash = hashes[CODEX_EVENT_LABEL[eventName]]
    if (trustedHash === undefined) {
      // Unlisted events cannot run Orca's hook without review, if at all.
      if (cleaned.length > 0) {
        nextHooks[eventName] = cleaned
      } else {
        delete nextHooks[eventName]
      }
      continue
    }
    const hook = buildCodexManagedHook(command, eventName)
    const definition: HookDefinition = { hooks: [hook] }
    // Report status before slow user hooks can leave the sidebar displaying the previous state.
    nextHooks[eventName] = [definition, ...cleaned]
    if (trustedHash === null) {
      // Listed entries without hashes need no approval.
      continue
    }
    managedTrustEntries.push({
      sourcePath: trustSourcePath,
      eventLabel: CODEX_EVENT_LABEL[eventName],
      groupIndex: 0,
      handlerIndex: 0,
      command,
      timeoutSec: hook.timeout,
      statusMessage: hook.statusMessage,
      trustedHash,
      // Orca's setting overrides Codex's /hooks off switch for this hook.
      enabled: true
    })
  }
  const trustEntries: CodexHookTrustWrite[] = [...mirroredTrustEntries, ...managedTrustEntries]
  const tomlPath = getCodexConfigTomlPath(runtimeHomePath)

  // The observer is reviewed by Codex. Never include it in either approval write.
  const expected = [...trustEntries]
  if (
    process.platform === 'darwin' &&
    process.env.ORCA_CODEX_SESSION_END_OBSERVER === '1' &&
    isOrcaCodexHome(runtimeHomePath) &&
    runtimeHomePath !== getSystemCodexHomePath() &&
    nextHooks.SessionEnd?.some((group) => group.hooks?.length)
  ) {
    const observer = command.replace(
      /^(?:: orca-agent-hook-form=\d+; )/,
      (prefix) => `${prefix}${HOOK_PARENT_CAPTURE}`
    )
    expected.push({
      sourcePath: trustSourcePath,
      eventLabel: 'session_end',
      groupIndex: nextHooks.SessionEnd.length,
      handlerIndex: 0,
      command: observer,
      timeoutSec: 1
    })
    nextHooks.SessionEnd.push({ hooks: [{ type: 'command', command: observer, timeout: 1 }] })
  }

  config.hooks = nextHooks
  writeManagedScript(scriptPath, getManagedScript())
  try {
    invalidateCodexRuntimeHookTrustProvenance(runtimeHomePath)
    // Config mirroring and approvals need the home before hooks.json creates it.
    mkdirSync(runtimeHomePath, { recursive: true })
    const mirrored = syncSystemConfigIntoManagedCodexHome({
      runtimeHomePath,
      systemHomePath: getSystemCodexHomePath()
    })
    complete = mirrored && complete
    writeCodexHookApprovalsBeforeEntries(
      tomlPath,
      managedTrustEntries,
      () => writeCodexHooksJson(configPath, nextHooks, { managedHome: true }),
      configPath
    )
  } catch (error) {
    return { kind: 'status', status: trustWriteError(configPath, false, error) }
  }
  try {
    // Reconcile revoked system approvals too; retaining old runtime trust would leave hooks approved.
    upsertHookTrustEntries(tomlPath, mirroredTrustEntries)
    removeStaleRuntimeHookTrustEntries(tomlPath, configPath, expected)
  } catch (error) {
    return { kind: 'status', status: trustWriteError(configPath, true, error) }
  }
  const snapshotted = snapshotCodexRuntimeHookTrustProvenance(runtimeHomePath)
  return { kind: 'written', complete: complete && snapshotted }
}

export function trustWriteError(
  configPath: string,
  managedHooksPresent: boolean,
  error: unknown
): AgentHookInstallStatus {
  const source = typeof error === 'object' && error !== null ? error : {}
  const code = 'code' in source ? source.code : undefined
  return {
    agent: 'codex',
    state: 'error',
    configPath: fileErrorPath(error) || configPath,
    ...(typeof code === 'string' ? { errorCode: code } : {}),
    managedHooksPresent,
    detail: `Codex hooks could not be written: ${errorMessage(error)}`
  }
}

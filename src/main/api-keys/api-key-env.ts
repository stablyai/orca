/**
 * API keys for a program: `orca keys run` for one child the CLI starts, and a bot's run at launch. The
 * program never gets a value: each key it may use becomes a grant in main, and its environment gets
 * the key's placeholder and the grant's gateway address (api-key-gateway-env.ts). Only keys that
 * allow env use qualify; the grant is approved once, by the key's rule, when it is made. Each grant's
 * `started` line is on disk before the grant exists; when one can't be written the key isn't granted.
 */
import type { ApiKeyAuditRecord, ApiKeyEntry } from '../../shared/api-keys/api-keys-types'
import type {
  ApiKeyRunLeaseResult,
  ApiKeyRunStartResult
} from '../../shared/api-keys/api-key-call-types'
import { apiKeyEnvName } from '../../shared/api-keys/api-key-validation'
import {
  apiKeyGatewayUrlEnvName,
  apiKeyPlaceholder
} from '../../shared/api-keys/api-key-gateway-env'
import type { BrowserPasswordAgentAuditCaller } from '../../shared/browser/passwords/browser-password-agent-access'
import {
  browserPasswordAgentAuditCaller,
  decideBrowserPasswordAgentAccess
} from '../browser-passwords/browser-password-agent-access-rule'
import {
  SEALED_AUDIT_STARTED,
  newSealedAuditUseId,
  recordBeforeUse
} from '../agent-secrets/sealed-audit-log'
import {
  API_KEY_PAIRED_DETAIL,
  findApiKey,
  type ApiKeyAgentCaller,
  type ApiKeyAgentDeps
} from './api-key-agent'
import { approveApiKeyGrant } from './api-key-approval'
import type { ApiKeyGateway } from './api-key-gateway'
import {
  API_KEY_GRANT_MAX_MS,
  API_KEY_RUN_LEASE_MS,
  API_KEY_RUN_RENEW_EVERY_MS,
  botSessionGrantOwner,
  newApiKeyGrantToken,
  type ApiKeyGrant
} from './api-key-grants'

export type ApiKeyGatewayPort = Pick<ApiKeyGateway, 'grants' | 'origin'>

const MAX_SHOWN_COMMAND = 600

export const API_KEY_RUN_NOT_RECORDED_DETAIL =
  'Orca could not record this use, so the program did not run. Ask the user to check that Orca can write to its data folder.'

// Line breaks, other control characters, zero-width and bidi marks: an agent's argument could
// otherwise draw a fake line in the dialog or reorder what the person reads.
// oxlint-disable-next-line no-control-regex -- SAFETY: matching control characters is the point.
const UNSHOWABLE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g

/** `text` with each character that could reshape a dialog written as a visible `\\uXXXX`. */
function showable(text: string): string {
  return text.replace(UNSHOWABLE, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

/** The program's base name only; arguments can carry anything. */
export function programName(command: string): string {
  const base = command.split(/[\\/]/).pop() ?? ''
  return showable(base).slice(0, 128) || '(unknown)'
}

/** The command line as the person approving it reads it: shown, never recorded. */
export function shownCommandLine(command: readonly string[]): string {
  const line = command
    .map((arg) =>
      /^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${showable(arg).replaceAll("'", `'\\''`)}'`
    )
    .join(' ')
  return line.length > MAX_SHOWN_COMMAND ? `${line.slice(0, MAX_SHOWN_COMMAND)}…` : line
}

/** A key's two variables: its placeholder and its gateway address for the key's first host. */
function grantEnv(origin: string, grant: ApiKeyGrant, entry: ApiKeyEntry): [string, string][] {
  const envName = apiKeyEnvName(entry)
  return [
    [envName, apiKeyPlaceholder(envName)],
    [apiKeyGatewayUrlEnvName(envName), `${origin}/${grant.token}/${entry.allowedHosts[0]}`]
  ]
}

const variablesOf = (entry: ApiKeyEntry): string[] => [
  apiKeyEnvName(entry),
  apiKeyGatewayUrlEnvName(apiKeyEnvName(entry))
]

/** `orca keys run`: one grant per named key, approved before the program starts. */
export async function apiKeyEnvForRun(
  deps: ApiKeyAgentDeps,
  gateway: ApiKeyGatewayPort,
  caller: ApiKeyAgentCaller,
  input: { keys: string[]; command: string[] }
): Promise<ApiKeyRunStartResult> {
  if (caller.pairedDeviceId !== undefined) {
    return { status: 'denied', detail: API_KEY_PAIRED_DETAIL }
  }
  const audited = browserPasswordAgentAuditCaller(caller.rpc, caller.agentSessionId, caller.bot)
  const program = programName(input.command[0] ?? '')
  // A key's use id once its grant is about to be made; its result line carries it too.
  const useIds = new Map<string, string>()
  const line = (
    entry: ApiKeyEntry | null,
    name: string,
    approval: ApiKeyAuditRecord['approval'],
    result: string
  ): ApiKeyAuditRecord => {
    const useId = entry ? useIds.get(entry.id) : undefined
    return {
      at: deps.now(),
      entryId: entry?.id ?? null,
      keyName: entry?.name ?? name.slice(0, 64),
      caller: audited,
      action: 'key-env',
      approval,
      launch: 'keys-run',
      program,
      ...(useId ? { useId } : {}),
      result
    }
  }
  const record = (...args: Parameters<typeof line>): Promise<boolean> =>
    deps.audit.append(line(...args))
  const entries: ApiKeyEntry[] = []
  for (const name of new Set(input.keys)) {
    const found = await findApiKey(deps, name)
    if (!found.ok) {
      await record(null, name, 'none', found.status)
      return { status: found.status, detail: found.detail }
    }
    if (!found.entry.envAllowed) {
      await record(found.entry, name, 'none', 'env_not_allowed')
      return {
        status: 'env_not_allowed',
        detail: `${name} may not be used by a program (Settings > API keys). Use \`orca http --key ${name}\` instead.`
      }
    }
    entries.push(found.entry)
  }
  const variables = entries.flatMap(variablesOf)
  if (new Set(variables).size !== variables.length) {
    return {
      status: 'invalid_request',
      detail: 'Two of these keys use the same environment variable.'
    }
  }
  const approvals: ApiKeyAuditRecord['approval'][] = []
  for (const entry of entries) {
    const approved = await approveApiKeyGrant(deps, entry, caller, audited, {
      title: 'Let a program use an API key?',
      touchId: `let ${program} use ${entry.name} until it exits`,
      dialogLines: [
        `Key: ${entry.name} (${entry.service})`,
        `Command: ${shownCommandLine(input.command)}`,
        `Until the program exits, it can send requests to ${entry.allowedHosts.join(', ')} through Orca, which adds the key. The program never gets the key.`
      ]
    })
    if (!approved.allowed) {
      await record(entry, entry.name, approved.approval, 'denied')
      return { status: 'denied', detail: `${approved.detail} The program did not run.` }
    }
    approvals.push(approved.approval)
  }
  const started = entries.map((entry, at) => {
    useIds.set(entry.id, newSealedAuditUseId())
    return line(entry, entry.name, approvals[at], SEALED_AUDIT_STARTED)
  })
  const failAll = async (): Promise<void> => {
    for (const [at, entry] of entries.entries()) {
      await record(entry, entry.name, approvals[at], 'failed')
    }
  }
  // Every key's started line is on disk before any grant exists.
  const used = await recordBeforeUse(
    (one) => deps.audit.append(one),
    started,
    async (): Promise<ApiKeyRunStartResult> => {
      // Made only once every key is approved, so no lease runs out while a person reads a dialog.
      const runId = newApiKeyGrantToken()
      const origin = await gateway.origin()
      const env: Record<string, string> = {}
      // Granted only once every grant exists: a run that fails partway gave the program nothing.
      for (const [at, entry] of entries.entries()) {
        const grant = gateway.grants.add(
          {
            owner: runId,
            entryId: entry.id,
            keyName: entry.name,
            caller: audited,
            approval: approvals[at],
            launch: 'keys-run',
            program
          },
          API_KEY_RUN_LEASE_MS
        )
        if (!grant) {
          gateway.grants.end(runId)
          await failAll()
          return { status: 'failed', detail: 'Orca has too many key grants open right now.' }
        }
        Object.assign(env, Object.fromEntries(grantEnv(origin, grant, entry)))
      }
      for (const [at, entry] of entries.entries()) {
        await record(entry, entry.name, approvals[at], 'granted')
      }
      return { status: 'ok', runId, env, renewEveryMs: API_KEY_RUN_RENEW_EVERY_MS }
    }
  )
  if (used.recorded) {
    return used.value
  }
  await failAll()
  return { status: 'failed', detail: API_KEY_RUN_NOT_RECORDED_DETAIL }
}

/** The CLI's lease on its run's grants while the child runs. */
export function renewApiKeyRun(gateway: ApiKeyGatewayPort, runId: string): ApiKeyRunLeaseResult {
  return { status: gateway.grants.renew(runId, API_KEY_RUN_LEASE_MS) ? 'ok' : 'ended' }
}

export function endApiKeyRun(gateway: ApiKeyGatewayPort, runId: string): ApiKeyRunLeaseResult {
  gateway.grants.end(runId)
  return { status: 'ended' }
}

/**
 * The grants a bot chat's launch gets: only keys that allow env use and list this bot under `allow`.
 * A launch has no one to ask, so `ask` keys stay out. Main started the run for this bot itself, so the
 * bot counts as verified here. The chat's grants from its last launch end first.
 */
export async function apiKeyEnvForBotLaunch(
  deps: Pick<ApiKeyAgentDeps, 'store' | 'audit' | 'now'>,
  gateway: ApiKeyGatewayPort,
  launch: { botId: string; sessionId: string }
): Promise<Record<string, string>> {
  const owner = botSessionGrantOwner(launch.sessionId)
  gateway.grants.end(owner)
  const list = await deps.store.list()
  if (!list.ok) {
    return {}
  }
  const caller: BrowserPasswordAgentAuditCaller = { kind: 'bot', id: launch.botId, verified: true }
  const entries = list.value.filter(
    (entry) =>
      entry.envAllowed && decideBrowserPasswordAgentAccess(entry.agentAccess, caller) === 'allow'
  )
  if (entries.length === 0) {
    return {}
  }
  const origin = await gateway.origin()
  const env: Record<string, string> = {}
  for (const entry of entries) {
    if (variablesOf(entry).some((name) => env[name] !== undefined)) {
      continue
    }
    const useId = newSealedAuditUseId()
    const line = (result: string): ApiKeyAuditRecord => ({
      at: deps.now(),
      entryId: entry.id,
      keyName: entry.name,
      caller,
      action: 'key-env',
      approval: 'allow-rule',
      launch: 'bot-launch',
      useId,
      result
    })
    // The grant is made only once its started line is on disk; a launch that can't record one stops
    // granting keys.
    const made = await recordBeforeUse(
      (one) => deps.audit.append(one),
      [line(SEALED_AUDIT_STARTED)],
      async () =>
        gateway.grants.add(
          {
            owner,
            entryId: entry.id,
            keyName: entry.name,
            caller,
            approval: 'allow-rule',
            launch: 'bot-launch'
          },
          API_KEY_GRANT_MAX_MS
        )
    )
    if (!made.recorded) {
      break
    }
    if (!made.value) {
      await deps.audit.append(line('failed'))
      break
    }
    Object.assign(env, Object.fromEntries(grantEnv(origin, made.value, entry)))
    await deps.audit.append(line('granted'))
  }
  return env
}

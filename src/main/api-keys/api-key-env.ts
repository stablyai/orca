/**
 * API keys in a program's environment: `orca keys run` for one child the CLI starts, and a bot's
 * run at launch. Values only go to keys that allow env use, and each one is remembered so Orca's own
 * logs and bot tool output scrub it.
 */
import type { ApiKeyAuditRecord, ApiKeyEntry } from '../../shared/api-keys/api-keys-types'
import type { ApiKeyRunEnvResult } from '../../shared/api-keys/api-key-call-types'
import { apiKeyEnvName } from '../../shared/api-keys/api-key-validation'
import type { BrowserPasswordAgentAuditCaller } from '../../shared/browser/passwords/browser-password-agent-access'
import {
  browserPasswordAgentAuditCaller,
  decideBrowserPasswordAgentAccess
} from '../browser-passwords/browser-password-agent-access-rule'
import {
  API_KEY_PAIRED_DETAIL,
  approveApiKeyUse,
  findApiKey,
  type ApiKeyAgentCaller,
  type ApiKeyAgentDeps
} from './api-key-agent'

/** The program's base name only; arguments can carry anything. */
export function programName(command: string): string {
  const base = command.split(/[\\/]/).pop() ?? ''
  return base.slice(0, 128) || '(unknown)'
}

/** `orca keys run`: the named keys' values for the CLI to put in one child's environment. */
export async function apiKeyEnvForRun(
  deps: ApiKeyAgentDeps,
  caller: ApiKeyAgentCaller,
  input: { keys: string[]; program: string }
): Promise<ApiKeyRunEnvResult> {
  if (caller.pairedDeviceId !== undefined) {
    return { status: 'denied', detail: API_KEY_PAIRED_DETAIL }
  }
  const audited = browserPasswordAgentAuditCaller(caller.rpc, caller.agentSessionId, caller.bot)
  const program = programName(input.program)
  const record = (
    entry: ApiKeyEntry | null,
    name: string,
    approval: ApiKeyAuditRecord['approval'],
    result: string
  ) =>
    deps.audit.append({
      at: deps.now(),
      entryId: entry?.id ?? null,
      keyName: entry?.name ?? name.slice(0, 64),
      caller: audited,
      action: 'key-env',
      approval,
      launch: 'keys-run',
      program,
      result
    })
  const entries: ApiKeyEntry[] = []
  for (const name of new Set(input.keys)) {
    const found = findApiKey(deps, name)
    if (!found.ok) {
      await record(null, name, 'none', found.status)
      return { status: found.status, detail: found.detail }
    }
    if (!found.entry.envAllowed) {
      await record(found.entry, name, 'none', 'env_not_allowed')
      return {
        status: 'env_not_allowed',
        detail: `${name} may not go into a program's environment (Settings > API keys). Use \`orca http --key ${name}\` instead.`
      }
    }
    entries.push(found.entry)
  }
  const envNames = entries.map(apiKeyEnvName)
  if (new Set(envNames).size !== envNames.length) {
    return {
      status: 'invalid_request',
      detail: 'Two of these keys use the same environment variable.'
    }
  }
  const env: Record<string, string> = {}
  for (const entry of entries) {
    const approved = await approveApiKeyUse(deps, entry, caller, audited, {
      title: 'Give a program an API key?',
      touchId: `run ${program} with ${entry.name} in its environment`,
      dialogLines: [
        `Key: ${entry.name} (${entry.service})`,
        `Program: ${program}`,
        'The program can read and print the key.'
      ]
    })
    if (!approved.allowed) {
      await record(entry, entry.name, approved.approval, 'denied')
      return {
        status: 'denied',
        detail: `${approved.detail} The program did not run.`
      }
    }
    const value = deps.store.value(entry.id)
    if (!value.ok) {
      await record(entry, entry.name, approved.approval, 'no_key')
      return {
        status: 'no_key',
        detail: `Orca could not read the value of ${entry.name}.`
      }
    }
    env[apiKeyEnvName(entry)] = value.value
    deps.rememberSecret(value.value)
    deps.store.touch(entry.id)
    await record(entry, entry.name, approved.approval, 'injected')
  }
  return { status: 'ok', env }
}

/**
 * The keys a bot's run gets in its environment at launch: only keys that allow env use and list
 * this bot under `allow`. A launch has no one to ask, so `ask` keys stay out. Main started the run
 * for this bot itself, so the bot counts as verified here.
 */
export async function apiKeyEnvForBotLaunch(
  deps: Pick<ApiKeyAgentDeps, 'store' | 'audit' | 'now' | 'rememberSecret'>,
  botId: string
): Promise<Record<string, string>> {
  const list = deps.store.list()
  if (!list.ok) {
    return {}
  }
  const caller: BrowserPasswordAgentAuditCaller = {
    kind: 'bot',
    id: botId,
    verified: true
  }
  const env: Record<string, string> = {}
  for (const entry of list.value) {
    if (
      !entry.envAllowed ||
      decideBrowserPasswordAgentAccess(entry.agentAccess, caller) !== 'allow'
    ) {
      continue
    }
    const name = apiKeyEnvName(entry)
    const value = env[name] === undefined ? deps.store.value(entry.id) : null
    if (!value?.ok) {
      continue
    }
    env[name] = value.value
    deps.rememberSecret(value.value)
    deps.store.touch(entry.id)
    await deps.audit.append({
      at: deps.now(),
      entryId: entry.id,
      keyName: entry.name,
      caller,
      action: 'key-env',
      approval: 'allow-rule',
      launch: 'bot-launch',
      result: 'injected'
    })
  }
  return env
}

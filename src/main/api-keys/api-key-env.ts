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
import { apiKeyEnvVariables } from '../../shared/api-keys/api-key-validation'
import { apiKeyPlaceholder } from '../../shared/api-keys/api-key-gateway-env'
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

// Control and format characters (line breaks, zero-width and bidi marks, soft hyphens), line and
// paragraph separators, and lone surrogates: an agent's argument could otherwise draw a fake line in
// the dialog, hide part of itself, or reorder what the person reads.
const UNSHOWABLE = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu

/**
 * `text` with each character that could reshape a dialog written as a visible `\\uXXXX`, and each
 * backslash doubled, so an argument that is the text `\\u000a` doesn't read as a line break.
 */
function showable(text: string): string {
  return text.replaceAll('\\', '\\\\').replace(UNSHOWABLE, (c) => {
    const code = c.codePointAt(0) ?? 0
    return code > 0xffff ? `\\u{${code.toString(16)}}` : `\\u${code.toString(16).padStart(4, '0')}`
  })
}

/** The program's base name only; arguments can carry anything. */
export function programName(command: string): string {
  const base = command.split(/[\\/]/).pop() ?? ''
  return showable(base).slice(0, 128) || '(unknown)'
}

/**
 * The command line as the person approving it reads it, in full: a run whose line is longer than
 * `MAX_SHOWN_COMMAND` is refused, never shown cut. Never recorded.
 */
export function shownCommandLine(command: readonly string[]): string {
  return command
    .map((arg) =>
      /^[\w@%+=:,./-]+$/.test(arg) ? arg : `'${showable(arg).replaceAll("'", `'\\''`)}'`
    )
    .join(' ')
}

/** A key's two variables: its placeholder and its gateway address for the key's first host. */
function grantEnv(origin: string, grant: ApiKeyGrant, entry: ApiKeyEntry): [string, string][] {
  const [envName, urlName] = apiKeyEnvVariables(entry)
  return [
    [envName, apiKeyPlaceholder(envName)],
    [urlName, `${origin}/${grant.token}/${entry.allowedHosts[0]}`]
  ]
}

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
  const command = shownCommandLine(input.command)
  if (command.length > MAX_SHOWN_COMMAND) {
    return {
      status: 'invalid_request',
      detail: `This command is too long to show the user in full (${MAX_SHOWN_COMMAND} characters at most). Put it in a script and run the script.`
    }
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
    // A key renamed between two lookups comes back under both names; its use ids go by its id.
    if (entries.some((named) => named.id === found.entry.id)) {
      return {
        status: 'invalid_request',
        detail: `${name} was renamed from another name in this run while Orca looked the keys up. Run again, naming each key once.`
      }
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
  const variables = entries.flatMap((entry) => apiKeyEnvVariables(entry))
  if (new Set(variables).size !== variables.length) {
    return {
      status: 'invalid_request',
      detail: 'Two of these keys use the same environment variable.'
    }
  }
  const approvals: ApiKeyAuditRecord['approval'][] = []
  for (const entry of entries) {
    const approved = await approveApiKeyGrant(deps, entry, caller, audited, {
      kind: 'program',
      program,
      command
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
      let origin: string
      try {
        origin = await gateway.origin()
      } catch (error) {
        console.warn('[api-keys] The key gateway could not start', error)
        await failAll()
        return { status: 'failed', detail: 'Orca could not start its key gateway.' }
      }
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

// The newest launch of each bot chat, by grant owner, per grant table. A launch still awaiting
// something when a relaunch ended the chat's grants grants nothing more, so none of its keys outlive
// that relaunch. Kept once the launch is done: a launch with a lower fence can get here after a newer
// one did (its earlier steps took longer), and must not end the newer launch's grants.
type BotLaunchSlot = { fence: number; me: symbol }
const newestBotLaunches = new WeakMap<object, Map<string, BotLaunchSlot>>()

/**
 * The grants a bot chat's launch gets: only keys that allow env use and list this bot under `allow`.
 * A launch has no one to ask, so `ask` keys stay out. Main started the run for this bot itself, so the
 * bot counts as verified here. The chat's grants from its earlier launches end first; a launch with a
 * lower fence than one already here gets nothing and ends nothing. The grants carry the launch's
 * fence, so the stop of this launch's agent ends them and an older one's stop does not.
 */
export async function apiKeyEnvForBotLaunch(
  deps: Pick<ApiKeyAgentDeps, 'store' | 'audit' | 'now'>,
  gateway: ApiKeyGatewayPort,
  launch: { botId: string; sessionId: string; fence: number }
): Promise<Record<string, string>> {
  const owner = botSessionGrantOwner(launch.sessionId)
  const launches = newestBotLaunches.get(gateway.grants) ?? new Map<string, BotLaunchSlot>()
  newestBotLaunches.set(gateway.grants, launches)
  const known = launches.get(owner)
  if (known && known.fence > launch.fence) {
    // An older launch that got here late: it gets nothing, and the newer launch keeps its grants.
    return {}
  }
  const me = Symbol(owner)
  launches.set(owner, { fence: launch.fence, me })
  gateway.grants.endLaunch(owner, launch.fence)
  const newest = (): boolean => launches.get(owner)?.me === me
  const env = await grantBotLaunch(deps, gateway, launch, owner, newest)
  return newest() ? env : {}
}

async function grantBotLaunch(
  deps: Pick<ApiKeyAgentDeps, 'store' | 'audit' | 'now'>,
  gateway: ApiKeyGatewayPort,
  { botId, fence }: { botId: string; fence: number },
  owner: string,
  newest: () => boolean
): Promise<Record<string, string>> {
  const list = await deps.store.list()
  if (!list.ok || !newest()) {
    return {}
  }
  const caller: BrowserPasswordAgentAuditCaller = { kind: 'bot', id: botId, verified: true }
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
    if (apiKeyEnvVariables(entry).some((name) => env[name] !== undefined)) {
      // Settings keeps two env-allowed keys out of one variable; a pair saved before that rule can't.
      console.warn(`[api-keys] A bot launch left out ${entry.name}: its env variable is taken.`)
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
    // The grant is made only once its started line is on disk, and only while this is still the
    // chat's newest launch; a launch that can't record one stops granting keys.
    const made = await recordBeforeUse(
      (one) => deps.audit.append(one),
      [line(SEALED_AUDIT_STARTED)],
      async () =>
        newest()
          ? gateway.grants.add(
              {
                owner,
                fence,
                entryId: entry.id,
                keyName: entry.name,
                caller,
                approval: 'allow-rule',
                launch: 'bot-launch'
              },
              API_KEY_GRANT_MAX_MS
            )
          : null
    )
    if (!made.recorded) {
      break
    }
    if (!made.value) {
      await deps.audit.append(line('failed'))
      if (newest()) {
        console.warn(`[api-keys] Too many key grants are open; a bot launch got no more keys.`)
      }
      break
    }
    Object.assign(env, Object.fromEntries(grantEnv(origin, made.value, entry)))
    await deps.audit.append(line('granted'))
  }
  return env
}

import { isDeepStrictEqual } from 'node:util'
import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { hasUnsupportedTuiAgentArgs } from '#shared/agent-launch/choices/tui-agent-launch-defaults'
import { SettingsUpdate } from '#shared/rpc-contract/client-ui/client-settings-params'
import { isPlainRecord } from '#shared/validation/plain-record'
import { normalizeTaskProviderSettings } from '#shared/work-items/task-providers'
import { normalizeWorkspaceCleanupRules } from '#shared/workspace-cleanup/workspace-cleanup-policy'
import { namedSetting } from '../arguments/args'
import { getRequiredStringFlag, getRequiredStringFlagAllowingEmpty } from '../arguments/flags'
import { describeQuoteStrippedJsonFlag } from '../arguments/quote-stripped-json-flag'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'

type Settings = Record<string, unknown>
type SettingsReply = { settings: Settings }
type SettingWrite = {
  method: 'settings.update' | 'settings.mutateAgentLaunch'
  params: Record<string, unknown>
}

const HIDDEN_VALUE = '<hidden>'
/** The host keeps the parts a write to these leaves out. It replaces every other setting as a whole. */
const MERGED_BY_HOST = new Set([
  'hostNotifications',
  'providerAccountOrder',
  'workspaceCleanupPolicy',
  'worktreeVisibilityDefaults'
])
const NESTED_KEYS_HINT =
  'Only these nested keys can be set: agentDefaultArgs.<agent>, agentDefaultEnv.<agent>.<NAME>, hostNotifications.<switch>, providerAccountOrder.<provider> and worktreeVisibilityDefaults.external. For any other setting pass the whole value.'

function refuse(message: string): never {
  throw new RuntimeClientError('invalid_argument', message)
}

async function callSettings<TResult>(
  client: HandlerContext['client'],
  method: 'settings.get' | SettingWrite['method'],
  params?: Record<string, unknown>
): Promise<RuntimeRpcSuccess<TResult>> {
  try {
    return await client.call<TResult>(method, params)
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Orca host cannot do this from the CLI yet. Update Orca on that host.'
      )
    }
    throw error
  }
}

/** Environment values can be secrets, so they are gone before anything looks up or prints a setting. */
function hideEnvironmentValues(settings: Settings): Settings {
  const environments = settings.agentDefaultEnv
  if (!isPlainRecord(environments)) {
    return settings
  }
  const hidden = Object.entries(environments).map(([agent, variables]) => [
    agent,
    isPlainRecord(variables)
      ? Object.fromEntries(Object.keys(variables).map((name) => [name, HIDDEN_VALUE]))
      : HIDDEN_VALUE
  ])
  return { ...settings, agentDefaultEnv: Object.fromEntries(hidden) }
}

async function readSettings(
  client: HandlerContext['client']
): Promise<RuntimeRpcSuccess<SettingsReply>> {
  const response = await callSettings<SettingsReply>(client, 'settings.get')
  return { ...response, result: { settings: hideEnvironmentValues(response.result.settings) } }
}

function readSetting(settings: Settings, key: string): unknown {
  let value: unknown = settings
  for (const part of key.split('.')) {
    value = isPlainRecord(value) && Object.hasOwn(value, part) ? value[part] : undefined
  }
  return value
}

function parseValue(key: string, raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    // The value can be a secret, so the error never repeats it.
    return refuse(
      describeQuoteStrippedJsonFlag('value', raw) ??
        `VALUE${namedSetting([key])} is not valid JSON. Put double quotes around text and single quotes around those, for example '"text"'. Numbers, true, false and null need no quotes.`
    )
  }
}

/** Orca keeps prBotAuthorOverrides sorted. In every other list the order is part of the value. */
function sameValue(key: string, left: unknown, right: unknown): boolean {
  const plain = (value: unknown): unknown => {
    const copy: unknown = value === undefined ? undefined : JSON.parse(JSON.stringify(value))
    return key === 'prBotAuthorOverrides' && Array.isArray(copy) ? copy.toSorted() : copy
  }
  return isDeepStrictEqual(plain(left), plain(right))
}

/** The host repairs these values without an error, so a bad one would clear or change a setting. */
function refuseRepairedValue(key: string, value: unknown, settings: Settings): void {
  const parsed = SettingsUpdate.safeParse({ [key]: value })
  // A newer host can know a value this CLI does not, so the host judges what fails here.
  if (!parsed.success) {
    return
  }
  const data: Settings = parsed.data
  const stored =
    key === 'workspaceCleanupPolicy' ? normalizeWorkspaceCleanupRules(value) : data[key]
  if (!sameValue(key, stored, value)) {
    refuse(
      `Orca does not accept this value for ${key} as it is. It would store ${JSON.stringify(stored) ?? 'nothing'}.`
    )
  }
  if (key === 'visibleTaskProviders' || key === 'defaultTaskSource') {
    const current = normalizeTaskProviderSettings({
      visibleTaskProviders: settings.visibleTaskProviders,
      defaultTaskSource: settings.defaultTaskSource
    })
    const wanted = { ...current, [key]: value }
    if (!sameValue(key, normalizeTaskProviderSettings(wanted), wanted)) {
      refuse('visibleTaskProviders must list every source once and include defaultTaskSource.')
    }
  }
}

function planWrite(key: string, value: unknown, settings: Settings): SettingWrite {
  const [root = '', name = '', variable = ''] = key.split('.')
  const depth = key.split('.').length
  if (root === 'agentDefaultArgs') {
    if (depth !== 2) {
      refuse('Set the arguments of one agent at a time: agentDefaultArgs.<agent>.')
    }
    if (isTuiAgent(name) && hasUnsupportedTuiAgentArgs(name, value)) {
      refuse(`Orca removes an argument in this value, because ${name} does not support it.`)
    }
    return {
      method: 'settings.mutateAgentLaunch',
      params: { type: 'arguments', agent: name, value }
    }
  }
  if (root === 'agentDefaultEnv') {
    if (depth !== 3) {
      refuse('Set one variable at a time: agentDefaultEnv.<agent>.<NAME>.')
    }
    if (value === HIDDEN_VALUE) {
      refuse(`${HIDDEN_VALUE} stands for a value that is not shown. Pass the real value.`)
    }
    return {
      method: 'settings.mutateAgentLaunch',
      params: { type: 'environment-set', agent: name, name: variable, value }
    }
  }
  if (key === 'nativeChatPermissionMode') {
    refuse(
      'This older setting also changes what agents in terminals may do without asking. Change agent permissions in Orca Settings.'
    )
  }
  if (key === 'deleteChatHistoryWithWorkspace') {
    const wanted = typeof value === 'boolean' ? value : 'true|false'
    refuse(
      `This older setting changes two others at once. Set each one alone: \`orca settings set deleteOrcaChatsWithWorkspace ${wanted}\` or \`orca settings set deleteAgentTranscriptsWithWorkspace ${wanted}\`.`
    )
  }
  if (depth === 1) {
    const current = readSetting(settings, key)
    if (MERGED_BY_HOST.has(key) && isPlainRecord(current) && isPlainRecord(value)) {
      const missing = Object.keys(current).filter((part) => !Object.hasOwn(value, part))
      if (missing.length > 0) {
        refuse(`Pass the whole value of ${key}. Missing: ${missing.join(', ')}.`)
      }
    }
    refuseRepairedValue(key, value, settings)
    return { method: 'settings.update', params: { [key]: value } }
  }
  // The host merges these itself, so the other entries stay.
  const merged =
    root === 'hostNotifications' ||
    root === 'providerAccountOrder' ||
    key === 'worktreeVisibilityDefaults.external'
  if (depth !== 2 || !merged) {
    refuse(NESTED_KEYS_HINT)
  }
  return { method: 'settings.update', params: { [root]: { [name]: value } } }
}

function explainRefusal(error: unknown, key: string, settings: Settings): unknown {
  if (!(error instanceof RuntimeClientError) || !/^(invalid_|runtime_error$)/.test(error.code)) {
    return error
  }
  const [root = '', agent = ''] = key.split('.')
  if (/^agentDefault(Args|Env)$/.test(root) && !isTuiAgent(agent)) {
    return new RuntimeClientError(error.code, `Orca on this host has no agent "${agent}".`)
  }
  if (!error.message.includes(`Unrecognized key: "${key.split('.').at(-1)}"`)) {
    return new RuntimeClientError(error.code, `${key}: ${error.message}`, error.data)
  }
  return new RuntimeClientError(
    error.code,
    readSetting(settings, key) === undefined
      ? `Orca on this host has no setting "${key}". Check the spelling, or update Orca on that host.`
      : `${key} can be read but not changed with this command.`
  )
}

export const HOST_SETTINGS_HANDLERS: Record<string, CommandHandler> = {
  'settings get': async ({ client, flags, json }) => {
    const response = await readSettings(client)
    if (!flags.has('key')) {
      printResult(response, json, ({ settings }) =>
        Object.entries(settings)
          .map(([key, value]) => `${key} = ${JSON.stringify(value)}`)
          .join('\n')
      )
      return
    }
    const key = getRequiredStringFlagAllowingEmpty(flags, 'key')
    const value = readSetting(response.result.settings, key)
    if (value === undefined) {
      refuse(
        `Orca on this host reports no setting "${key}". It is not set there, misspelled, or that Orca is older. Run \`orca settings get\` to list all.`
      )
    }
    printResult({ ...response, result: { key, value } }, json, () => JSON.stringify(value))
  },
  'settings set': async ({ client, flags, json }) => {
    const key = getRequiredStringFlag(flags, 'key')
    const value = parseValue(key, getRequiredStringFlagAllowingEmpty(flags, 'value'))
    const { settings } = (await readSettings(client)).result
    const { method, params } = planWrite(key, value, settings)
    let response: RuntimeRpcSuccess<SettingsReply>
    try {
      response = await callSettings<SettingsReply>(client, method, params)
    } catch (error) {
      throw explainRefusal(error, key, settings)
    }
    if (params.type === 'environment-set') {
      printResult(
        { ...response, result: { key, value: HIDDEN_VALUE } },
        json,
        () => `Saved ${key}. Its value is not shown.`
      )
      return
    }
    const stored = readSetting(response.result.settings, key)
    if (stored === undefined) {
      printResult(
        { ...response, result: { key, value, reported: false } },
        json,
        () => `Saved ${key}. Orca does not report this setting back.`
      )
      return
    }
    // Orca puts launch arguments in its own order, so those are only shown.
    if (params.type !== 'arguments' && !sameValue(key, stored, value)) {
      throw new RuntimeClientError(
        'setting_stored_differently',
        `Orca stored a different value: ${key} = ${JSON.stringify(stored)}`
      )
    }
    printResult(
      { ...response, result: { key, value: stored } },
      json,
      () => `${key} = ${JSON.stringify(stored)}`
    )
  }
}

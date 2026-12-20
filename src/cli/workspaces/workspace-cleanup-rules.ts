import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  readHostWorkspaceCleanupRules,
  serializeWorkspaceCleanupRulesForHost,
  type WorkspaceCleanupRules
} from '../../shared/workspace-cleanup/workspace-cleanup-policy'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { quoteCliCommandArgument } from '../arguments/shell-command-quote'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { resolveInvokedCliCommand } from '../orchestration/recovery/runtime-compatibility'
import { printResult } from '../output/command-result-output'
import { isRequestUnsent } from '../runtime/connection/client-error-recovery'
import { RuntimeClientError, type RuntimeCallOptions } from '../runtime/connection/types'

const TIMEOUT_MS = 15_000
const UNSUPPORTED_MSG =
  'This Orca host does not support automatic workspace cleanup rules. Update Orca on that host.'
const INDETERMINATE_CODE_RE =
  /^(runtime_(timeout|unavailable|disconnected|connection_failed)|remote_runtime_unavailable|invalid_runtime_response)$/
const RULE_ENTRIES = [
  ['bot-workspaces', 'botWorkspaces'],
  ['merged', 'merged'],
  ['unchanged', 'unchanged'],
  ['inactive', 'inactive'],
  ['automation-runs', 'automationRuns'],
  ['orchestration-workers', 'orchestrationWorkers']
] as const

type SettingsReply = { settings?: { workspaceCleanupPolicy?: unknown } }

function formatRules(rules: WorkspaceCleanupRules, supportsBot: boolean): string {
  const rows = RULE_ENTRIES.map(([name, key]) => {
    if (key === 'botWorkspaces' && !supportsBot) {
      return `${name}: unsupported (update Orca on this host)`
    }
    const r = rules[key]
    const age = 'afterDays' in r ? `; after ${r.afterDays} day(s)` : ''
    const action = 'action' in r ? `; ${r.action}` : ''
    return `${name}: ${r.enabled ? 'on' : 'off'}${age}${action}`
  })
  return [
    'Global cleanup rules on this host (project overrides still apply):',
    ...rows,
    `keep-when: ${rules.keepWhen}`
  ].join('\n')
}

function readRulesHint(flags: Map<string, string | boolean>): string {
  const cmd = `${resolveInvokedCliCommand()} workspace cleanup rules`
  const env = getOptionalStringFlag(flags, 'environment')
  if (env) {
    return `\`${cmd} --environment ${quoteCliCommandArgument(env)}\``
  }
  return flags.has('pairing-code') ? `\`${cmd}\` on the same paired host` : `\`${cmd}\``
}

async function callSettings(
  client: HandlerContext['client'],
  method: 'settings.get' | 'settings.update',
  params?: unknown,
  options?: RuntimeCallOptions
): Promise<RuntimeRpcSuccess<SettingsReply>> {
  try {
    return await client.call<SettingsReply>(method, params, { timeoutMs: TIMEOUT_MS, ...options })
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      throw new RuntimeClientError('incompatible_runtime', UNSUPPORTED_MSG)
    }
    throw error
  }
}

async function readSnapshot(client: HandlerContext['client']) {
  const snapshot = await callSettings(client, 'settings.get')
  const parsed = readHostWorkspaceCleanupRules(snapshot.result?.settings)
  if (!parsed.supported) {
    throw new RuntimeClientError('incompatible_runtime', UNSUPPORTED_MSG)
  }
  return { snapshot, parsed }
}

export const WORKSPACE_CLEANUP_RULE_HANDLERS: Record<string, CommandHandler> = {
  'workspace cleanup rules': async ({ client, json }) => {
    const { snapshot, parsed } = await readSnapshot(client)
    printResult({ ...snapshot, result: parsed.rules }, json, (rules) =>
      formatRules(rules, parsed.supportsBotWorkspaces)
    )
  },
  'workspace cleanup rules set': async ({ client, flags, json }) => {
    const rule = getRequiredStringFlag(flags, 'rule')
    const entry = RULE_ENTRIES.find(([name]) => name === rule)
    if (!entry) {
      throw new RuntimeClientError(
        'invalid_argument',
        `--rule must be one of: ${RULE_ENTRIES.map(([name]) => name).join(', ')}`
      )
    }
    if (flags.has('on') === flags.has('off') || (flags.get('on') ?? flags.get('off')) !== true) {
      throw new RuntimeClientError('invalid_argument', 'Pass exactly one bare --on or --off.')
    }
    const enabled = flags.has('on')
    const { snapshot, parsed } = await readSnapshot(client)
    if (rule === 'bot-workspaces' && !parsed.supportsBotWorkspaces) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Orca host does not support the bot-workspaces cleanup rule yet. Update Orca on that host.'
      )
    }
    const nextRules: WorkspaceCleanupRules = {
      ...parsed.rules,
      [entry[1]]: { ...parsed.rules[entry[1]], enabled }
    }
    const runtimeId = snapshot._meta.runtimeId
    const params = {
      workspaceCleanupPolicy: serializeWorkspaceCleanupRulesForHost(
        nextRules,
        parsed.supportsBotWorkspaces
      )
    }
    let response: RuntimeRpcSuccess<SettingsReply>
    try {
      response = await callSettings(client, 'settings.update', params, {
        preflightRuntimeId: runtimeId,
        requestSelection: {
          paramsForStatus: (s) => {
            const observed = typeof s === 'object' && s && 'runtimeId' in s ? s.runtimeId : null
            if (!runtimeId || observed !== runtimeId) {
              throw new RuntimeClientError(
                'runtime_environment_changed',
                'The host changed after reading its cleanup rules. Read the rules again before retrying.'
              )
            }
            return params
          }
        }
      })
    } catch (error) {
      if (
        error instanceof RuntimeClientError &&
        INDETERMINATE_CODE_RE.test(error.code) &&
        !isRequestUnsent(error)
      ) {
        throw new RuntimeClientError(
          error.code,
          `Stopped waiting for cleanup rules to be saved. The host may still have applied them; read ${readRulesHint(flags)} before retrying.`,
          error.data
        )
      }
      throw error
    }
    const saved = readHostWorkspaceCleanupRules(response.result?.settings)
    const rules = saved.supported ? saved.rules : nextRules
    const supportsBot = saved.supported ? saved.supportsBotWorkspaces : parsed.supportsBotWorkspaces
    printResult({ ...response, result: { rule, enabled, rules } }, json, () =>
      [`Saved ${rule}: ${enabled ? 'on' : 'off'}.`, formatRules(rules, supportsBot)].join('\n')
    )
  }
}

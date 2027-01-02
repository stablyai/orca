import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import type { ParamsThen } from '#shared/rpc-contract/rpc-typed-call'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  WORKSPACE_CLEANUP_KEEP_WHEN_VALUES,
  WORKSPACE_CLEANUP_POLICY_MAX_DAYS,
  WORKSPACE_CLEANUP_POLICY_MIN_DAYS,
  readHostWorkspaceCleanupRules,
  serializeWorkspaceCleanupRulesForHost,
  type WorkspaceCleanupKeepWhen,
  type WorkspaceCleanupRules
} from '#shared/workspace-cleanup/workspace-cleanup-policy'
import {
  WORKSPACE_CLEANUP_APPLY_TIMEOUT_MS,
  type WorkspaceCleanupApplyResult
} from '#shared/workspace-cleanup/workspace-cleanup-run'
import {
  getOptionalPositiveIntegerFlag,
  getOptionalStringFlag,
  getPresentStringFlag
} from '../arguments/flags'
import { quoteCliCommandArgument } from '../arguments/shell-command-quote'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { resolveInvokedCliCommand } from '../orchestration/recovery/runtime-compatibility'
import { printResult } from '../output/command-result-output'
import { isRequestUnsent } from '../runtime/connection/client-error-recovery'
import { RuntimeClientError, type RuntimeCallOptions } from '../runtime/connection/types'

const READ_TIMEOUT_MS = 15_000
const APPLY_RPC_TIMEOUT_MS = WORKSPACE_CLEANUP_APPLY_TIMEOUT_MS + 5_000
const UNSUPPORTED_MSG =
  'This Orca host does not support automatic workspace cleanup rules. Update Orca on that host.'
const UNSUPPORTED_WRITE_MSG =
  'This Orca host does not support updating automatic workspace cleanup rules from the CLI yet. Update Orca on that host.'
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

const RULES_USAGE = RULE_ENTRIES.map(([name]) => name).join(', ')
const KEEP_WHEN_USAGE = WORKSPACE_CLEANUP_KEEP_WHEN_VALUES.join(', ')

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

function readKeepWhenFlag(
  flags: Map<string, string | boolean>
): WorkspaceCleanupKeepWhen | undefined {
  const value = getPresentStringFlag(flags, 'keep-when')
  if (value === undefined) {
    return undefined
  }
  const matched = WORKSPACE_CLEANUP_KEEP_WHEN_VALUES.find((candidate) => candidate === value)
  if (!matched) {
    throw new RuntimeClientError(
      'invalid_argument',
      `--keep-when must be one of: ${KEEP_WHEN_USAGE}`
    )
  }
  return matched
}

async function callRuleRpc<Method extends 'settings.get' | 'workspaceCleanup.applyRules'>(
  client: HandlerContext['client'],
  method: Method,
  ...rest: ParamsThen<RpcSendParams<Method>, [options?: RuntimeCallOptions]>
): Promise<RuntimeRpcSuccess<RpcResultByMethod[Method]>>
async function callRuleRpc(
  client: HandlerContext['client'],
  method: 'settings.get' | 'workspaceCleanup.applyRules',
  params?: unknown,
  options?: RuntimeCallOptions
): Promise<RuntimeRpcSuccess<unknown>> {
  const timeoutMs =
    method === 'workspaceCleanup.applyRules' ? APPLY_RPC_TIMEOUT_MS : READ_TIMEOUT_MS
  try {
    return await client.call<unknown>(method, params, { timeoutMs, ...options })
  } catch (error) {
    if (isMethodMissing(error, HOSTS_BEFORE.v1_4_307)) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        method === 'workspaceCleanup.applyRules' ? UNSUPPORTED_WRITE_MSG : UNSUPPORTED_MSG
      )
    }
    throw error
  }
}

async function readSnapshot(client: HandlerContext['client']) {
  const snapshot = await callRuleRpc(client, 'settings.get')
  const parsed = readHostWorkspaceCleanupRules(snapshot.result?.settings)
  if (!parsed.supported) {
    throw new RuntimeClientError('incompatible_runtime', UNSUPPORTED_MSG)
  }
  return { snapshot, parsed }
}

export const WORKSPACE_CLEANUP_RULE_HANDLERS: Record<string, CommandHandler> = {
  'workspace cleanup rules': async ({ client, json }) => {
    const { snapshot, parsed } = await readSnapshot(client)
    printResult(
      {
        ...snapshot,
        result: serializeWorkspaceCleanupRulesForHost(parsed.rules, parsed.supportsBotWorkspaces)
      },
      json,
      () => formatRules(parsed.rules, parsed.supportsBotWorkspaces)
    )
  },
  'workspace cleanup rules set': async ({ client, flags, json }) => {
    const rule = getPresentStringFlag(flags, 'rule')
    const entry = rule === undefined ? undefined : RULE_ENTRIES.find(([name]) => name === rule)
    if (rule !== undefined && !entry) {
      throw new RuntimeClientError('invalid_argument', `--rule must be one of: ${RULES_USAGE}`)
    }
    const hasOn = flags.has('on')
    const hasOff = flags.has('off')
    if (
      (hasOn && hasOff) ||
      ((hasOn || hasOff) && (flags.get('on') ?? flags.get('off')) !== true)
    ) {
      throw new RuntimeClientError('invalid_argument', 'Pass exactly one bare --on or --off.')
    }
    const enabled = hasOn ? true : hasOff ? false : undefined
    const rawAfterDays = getPresentStringFlag(flags, 'after-days')
    const afterDays =
      rawAfterDays === undefined ? undefined : getOptionalPositiveIntegerFlag(flags, 'after-days')
    const keepWhen = readKeepWhenFlag(flags)
    if (enabled !== undefined && !entry) {
      throw new RuntimeClientError('invalid_argument', '--on or --off requires --rule.')
    }
    if (afterDays !== undefined) {
      if (!entry) {
        throw new RuntimeClientError('invalid_argument', '--after-days requires --rule.')
      }
      if (entry[1] !== 'unchanged' && entry[1] !== 'inactive') {
        throw new RuntimeClientError(
          'invalid_argument',
          `${entry[0]} has no age; --after-days applies only to unchanged and inactive.`
        )
      }
      if (
        afterDays < WORKSPACE_CLEANUP_POLICY_MIN_DAYS ||
        afterDays > WORKSPACE_CLEANUP_POLICY_MAX_DAYS
      ) {
        throw new RuntimeClientError(
          'invalid_argument',
          `--after-days must be between ${WORKSPACE_CLEANUP_POLICY_MIN_DAYS} and ${WORKSPACE_CLEANUP_POLICY_MAX_DAYS}.`
        )
      }
    }
    if (enabled === undefined && afterDays === undefined && keepWhen === undefined) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Nothing to change. Pass --on/--off, --after-days, or --keep-when.'
      )
    }
    const { snapshot, parsed } = await readSnapshot(client)
    if (entry?.[0] === 'bot-workspaces' && !parsed.supportsBotWorkspaces) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Orca host does not support the bot-workspaces cleanup rule yet. Update Orca on that host.'
      )
    }
    const nextRules: WorkspaceCleanupRules = { ...parsed.rules }
    if (keepWhen !== undefined) {
      nextRules.keepWhen = keepWhen
    }
    if (entry) {
      const withEnabled = <T extends { enabled: boolean }>(rule: T): T => ({
        ...rule,
        ...(enabled !== undefined ? { enabled } : {})
      })
      const withAge = <T extends { enabled: boolean; afterDays: number }>(rule: T): T => ({
        ...withEnabled(rule),
        ...(afterDays !== undefined ? { afterDays } : {})
      })
      switch (entry[1]) {
        case 'unchanged':
          nextRules.unchanged = withAge(nextRules.unchanged)
          break
        case 'inactive':
          nextRules.inactive = withAge(nextRules.inactive)
          break
        case 'merged':
          nextRules.merged = withEnabled(nextRules.merged)
          break
        case 'botWorkspaces':
          nextRules.botWorkspaces = withEnabled(nextRules.botWorkspaces)
          break
        case 'automationRuns':
          nextRules.automationRuns = withEnabled(nextRules.automationRuns)
          break
        case 'orchestrationWorkers':
          nextRules.orchestrationWorkers = withEnabled(nextRules.orchestrationWorkers)
          break
      }
    }
    const runtimeId = snapshot._meta.runtimeId
    const worktreeIds: string[] = []
    const params = {
      rules: serializeWorkspaceCleanupRulesForHost(nextRules, parsed.supportsBotWorkspaces),
      expectedRules: serializeWorkspaceCleanupRulesForHost(
        parsed.rules,
        parsed.supportsBotWorkspaces
      ),
      worktreeIds,
      timeoutMs: WORKSPACE_CLEANUP_APPLY_TIMEOUT_MS
    }
    let response: RuntimeRpcSuccess<WorkspaceCleanupApplyResult>
    try {
      response = await callRuleRpc(client, 'workspaceCleanup.applyRules', params, {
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
    const status =
      typeof response.result === 'object' && response.result !== null && 'status' in response.result
        ? response.result.status
        : undefined
    if (status === 'not-saved') {
      throw new RuntimeClientError(
        'workspace_cleanup_rules_not_saved',
        `The host did not save the cleanup rule change because cleanup rules changed concurrently or a cleanup pass is currently running. Read ${readRulesHint(flags)} before retrying.`
      )
    }
    if (status !== 'done') {
      throw new RuntimeClientError(
        'invalid_runtime_response',
        `Could not confirm whether the host saved the cleanup rule change. Read ${readRulesHint(flags)} before retrying.`
      )
    }
    const changes: string[] = []
    if (entry) {
      if (enabled !== undefined) {
        changes.push(`${enabled ? 'Enabled' : 'Disabled'} ${entry[0]}`)
      }
      if (afterDays !== undefined) {
        changes.push(`set ${entry[0]} age to ${afterDays} day(s)`)
      }
    }
    if (keepWhen !== undefined) {
      changes.push(`set keep-when to ${keepWhen}`)
    }
    printResult(
      {
        ...response,
        result: {
          ...(entry ? { rule: entry[0], enabled: nextRules[entry[1]].enabled } : {}),
          ...(afterDays !== undefined ? { afterDays } : {}),
          ...(keepWhen !== undefined ? { keepWhen } : {}),
          rules: params.rules
        }
      },
      json,
      () =>
        [
          `Saved: ${changes.join('; ')}.`,
          formatRules(nextRules, parsed.supportsBotWorkspaces)
        ].join('\n')
    )
  }
}

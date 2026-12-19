import type { WorkspaceCleanupRules } from '../../shared/workspace-cleanup/workspace-cleanup-policy'
import {
  WORKSPACE_CLEANUP_APPLY_TIMEOUT_MS,
  type WorkspaceCleanupApplyResult
} from '../../shared/workspace-cleanup/workspace-cleanup-run'
import { getRequiredStringFlag } from '../arguments/flags'
import type { CommandHandler } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { callWorkspaceCleanup } from './workspace-cleanup'

const RULE_NAMES = {
  'bot-workspaces': 'botWorkspaces',
  merged: 'merged',
  unchanged: 'unchanged',
  inactive: 'inactive',
  'automation-runs': 'automationRuns',
  'orchestration-workers': 'orchestrationWorkers'
} as const

function formatRules(rules: WorkspaceCleanupRules): string {
  const rows = Object.entries(RULE_NAMES).map(([name, key]) => {
    const rule = rules[key]
    const age = 'afterDays' in rule ? `; after ${rule.afterDays} day(s)` : ''
    const action = 'action' in rule ? `; ${rule.action}` : ''
    return `${name}: ${rule.enabled ? 'on' : 'off'}${age}${action}`
  })
  return [
    'Global cleanup rules on this host (project overrides still apply):',
    ...rows,
    `keep-when: ${rules.keepWhen}`
  ].join('\n')
}

export const WORKSPACE_CLEANUP_RULE_HANDLERS: Record<string, CommandHandler> = {
  'workspace cleanup rules': async ({ client, json }) => {
    printResult(
      await callWorkspaceCleanup<WorkspaceCleanupRules>(client, 'workspaceCleanup.getRules'),
      json,
      formatRules
    )
  },
  'workspace cleanup rules set': async ({ client, flags, json }) => {
    const rule = getRequiredStringFlag(flags, 'rule')
    const key = Object.entries(RULE_NAMES).find(([name]) => name === rule)?.[1]
    if (!key) {
      throw new RuntimeClientError(
        'invalid_argument',
        `--rule must be one of: ${Object.keys(RULE_NAMES).join(', ')}`
      )
    }
    if (flags.has('on') === flags.has('off') || (flags.get('on') ?? flags.get('off')) !== true) {
      throw new RuntimeClientError('invalid_argument', 'Pass exactly one bare --on or --off.')
    }
    const enabled = flags.has('on')
    const snapshot = await callWorkspaceCleanup<WorkspaceCleanupRules>(
      client,
      'workspaceCleanup.getRules'
    )
    const expectedRules = snapshot.result
    const rules = { ...expectedRules, [key]: { ...expectedRules[key], enabled } }
    const params = {
      rules,
      expectedRules,
      worktreeIds: [],
      timeoutMs: WORKSPACE_CLEANUP_APPLY_TIMEOUT_MS
    }
    const response = await callWorkspaceCleanup<WorkspaceCleanupApplyResult>(
      client,
      'workspaceCleanup.applyRules',
      params,
      {
        timeoutMs: WORKSPACE_CLEANUP_APPLY_TIMEOUT_MS + 5_000,
        preflightRuntimeId: snapshot._meta.runtimeId,
        requestSelection: {
          paramsForStatus: (status) => {
            if (
              !status ||
              typeof status !== 'object' ||
              !('runtimeId' in status) ||
              status.runtimeId !== snapshot._meta.runtimeId
            ) {
              throw new RuntimeClientError(
                'runtime_environment_changed',
                'The host changed after reading its cleanup rules. Read the rules again before retrying.'
              )
            }
            return params
          }
        }
      }
    )
    if (response.result.status !== 'done') {
      throw new RuntimeClientError(
        'workspace_cleanup_rules_not_saved',
        'Cleanup rules were not saved: they changed, the runner stayed busy, or storage was unavailable. Read the rules before retrying.'
      )
    }
    printResult({ ...response, result: { rule, enabled, rules } }, json, () =>
      [`Saved ${rule}: ${enabled ? 'on' : 'off'}.`, formatRules(rules)].join('\n')
    )
  }
}

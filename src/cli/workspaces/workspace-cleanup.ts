import type {
  WorkspaceCleanupPreview,
  WorkspaceCleanupReport,
  WorkspaceCleanupRun
} from '../../shared/workspace-cleanup/workspace-cleanup-run'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError, type RuntimeCallOptions } from '../runtime/connection/types'
import {
  formatWorkspaceCleanupPreview,
  formatWorkspaceCleanupReport,
  formatWorkspaceCleanupRun,
  NO_WORKSPACE_CLEANUP_RULE_ON
} from './workspace-cleanup-format'

// Preview reads Git for every workspace; a run also re-checks and removes each match before it answers.
const WORKSPACE_CLEANUP_EVALUATE_TIMEOUT_MS = 10 * 60_000

export async function callWorkspaceCleanup<TResult>(
  client: HandlerContext['client'],
  method:
    | 'workspaceCleanup.preview'
    | 'workspaceCleanup.runNow'
    | 'workspaceCleanup.report'
    | 'workspaceCleanup.getRules'
    | 'workspaceCleanup.applyRules',
  params?: unknown,
  options?: RuntimeCallOptions
): Promise<RuntimeRpcSuccess<TResult>> {
  try {
    return await client.call<TResult>(
      method,
      params,
      method === 'workspaceCleanup.report' || method === 'workspaceCleanup.getRules'
        ? options
        : { timeoutMs: WORKSPACE_CLEANUP_EVALUATE_TIMEOUT_MS, ...options }
    )
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Orca host does not support the requested workspace cleanup command. Update Orca on that host.'
      )
    }
    if (
      error instanceof RuntimeClientError &&
      error.code === 'runtime_timeout' &&
      method === 'workspaceCleanup.applyRules'
    ) {
      throw new RuntimeClientError(
        'runtime_timeout',
        'Stopped waiting for cleanup rules to be saved. The host may still apply them; read `orca workspace cleanup rules` before retrying.'
      )
    }
    if (
      error instanceof RuntimeClientError &&
      error.code === 'runtime_timeout' &&
      method === 'workspaceCleanup.runNow'
    ) {
      throw new RuntimeClientError(
        'runtime_timeout',
        'Timed out waiting for the cleanup run. It may still be going on the host; check `orca workspace cleanup report`.'
      )
    }
    throw error
  }
}

export const WORKSPACE_CLEANUP_HANDLERS: Record<string, CommandHandler> = {
  'workspace cleanup preview': async ({ client, json }) => {
    printResult(
      await callWorkspaceCleanup<WorkspaceCleanupPreview>(client, 'workspaceCleanup.preview'),
      json,
      formatWorkspaceCleanupPreview
    )
  },
  'workspace cleanup run': async ({ client, json }) => {
    const response = await callWorkspaceCleanup<WorkspaceCleanupRun>(
      client,
      'workspaceCleanup.runNow',
      { trigger: 'cli' }
    )
    // A run with no rule on watches nothing, so its receipt is empty. The lookup only picks the wording,
    // so a failed one prints the receipt rather than discarding a run that finished.
    const rulesOff =
      !json &&
      response.result.rows.length === 0 &&
      !response.result.error &&
      (await callWorkspaceCleanup<WorkspaceCleanupReport>(client, 'workspaceCleanup.report').then(
        (report) => report.result.nextRunAt === null,
        () => false
      ))
    printResult(response, json, (run) =>
      rulesOff ? NO_WORKSPACE_CLEANUP_RULE_ON : formatWorkspaceCleanupRun(run)
    )
  },
  'workspace cleanup report': async ({ client, json }) => {
    printResult(
      await callWorkspaceCleanup<WorkspaceCleanupReport>(client, 'workspaceCleanup.report'),
      json,
      formatWorkspaceCleanupReport
    )
  }
}

import type {
  WorkspaceCleanupPreview,
  WorkspaceCleanupReport,
  WorkspaceCleanupRun
} from '../../shared/workspace-cleanup/workspace-cleanup-run'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { followUpServerFlag } from '../hosts/remote-server-selection'
import { printResult } from '../output/command-result-output'
import { isReplyLost } from '../runtime/connection/client-error-recovery'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  formatWorkspaceCleanupPreview,
  formatWorkspaceCleanupReport,
  formatWorkspaceCleanupRun,
  NO_WORKSPACE_CLEANUP_RULE_ON
} from './workspace-cleanup-format'

// Preview reads Git for every workspace; a run also re-checks and removes each match before it answers.
const WORKSPACE_CLEANUP_EVALUATE_TIMEOUT_MS = 10 * 60_000

async function callWorkspaceCleanup<TResult>(
  client: HandlerContext['client'],
  method: 'workspaceCleanup.preview' | 'workspaceCleanup.runNow' | 'workspaceCleanup.report',
  params?: unknown,
  serverFlag?: string
): Promise<RuntimeRpcSuccess<TResult>> {
  try {
    return await client.call<TResult>(
      method,
      params,
      method === 'workspaceCleanup.report'
        ? undefined
        : { timeoutMs: WORKSPACE_CLEANUP_EVALUATE_TIMEOUT_MS }
    )
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'method_not_found') {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Orca host does not support workspace cleanup commands yet. Update Orca on that host.'
      )
    }
    if (isReplyLost(error) && method === 'workspaceCleanup.runNow') {
      const reason =
        error.code === 'runtime_timeout' ? 'Timed out waiting for the cleanup run.' : error.message
      const pairingHint = client.environmentSelector
        ? ' The report looks up server names in your current pairings.'
        : ''
      throw new RuntimeClientError(
        error.code,
        `${reason} It may still be running on the host. Check \`orca workspace cleanup report${serverFlag ? ` ${serverFlag}` : ''}\`.${pairingHint}`
      )
    }
    throw error
  }
}

export const WORKSPACE_CLEANUP_HANDLERS: Record<string, CommandHandler> = {
  'workspace cleanup preview': async ({ client, json }) => {
    const response = await callWorkspaceCleanup<WorkspaceCleanupPreview>(
      client,
      'workspaceCleanup.preview'
    )
    const scopeNote =
      'This preview includes only workspaces local to the selected Orca host. SSH-backed workspaces are excluded. Use --environment <name> to preview another paired server.'
    printResult(
      { ...response, result: { ...response.result, scopeNote } },
      json,
      (preview) => `${formatWorkspaceCleanupPreview(preview)}\n\n${preview.scopeNote}`
    )
  },
  'workspace cleanup run': async ({ client, flags, json }) => {
    const response = await callWorkspaceCleanup<WorkspaceCleanupRun>(
      client,
      'workspaceCleanup.runNow',
      { trigger: 'cli' },
      followUpServerFlag(flags)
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

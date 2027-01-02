import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import type { ParamsThen } from '#shared/rpc-contract/rpc-typed-call'
import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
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

type WorkspaceCleanupMethod =
  | 'workspaceCleanup.preview'
  | 'workspaceCleanup.runNow'
  | 'workspaceCleanup.report'

async function callWorkspaceCleanup<Method extends WorkspaceCleanupMethod>(
  client: HandlerContext['client'],
  method: Method,
  ...rest: ParamsThen<RpcSendParams<Method>, [serverFlag?: string]>
): Promise<RuntimeRpcSuccess<RpcResultByMethod[Method]>>
async function callWorkspaceCleanup(
  client: HandlerContext['client'],
  method: WorkspaceCleanupMethod,
  params?: unknown,
  serverFlag?: string
): Promise<RuntimeRpcSuccess<unknown>> {
  try {
    return await client.call<unknown>(
      method,
      params,
      method === 'workspaceCleanup.report'
        ? undefined
        : { timeoutMs: WORKSPACE_CLEANUP_EVALUATE_TIMEOUT_MS }
    )
  } catch (error) {
    if (isMethodMissing(error, HOSTS_BEFORE.v1_4_259)) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'This Orca host does not support workspace cleanup commands yet. Update Orca on that host.'
      )
    }
    if (
      method === 'workspaceCleanup.preview' &&
      error instanceof RuntimeClientError &&
      error.code === 'invalid_argument' &&
      /unrecognized key.*explain/i.test(error.message)
    ) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'Update Orca on the host to see individual cleanup rules, or omit --explain.'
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
  'workspace cleanup preview': async ({ client, flags, json }) => {
    printResult(
      await callWorkspaceCleanup(
        client,
        'workspaceCleanup.preview',
        flags.get('explain') === true ? { explain: true } : undefined
      ),
      json,
      formatWorkspaceCleanupPreview
    )
  },
  'workspace cleanup run': async ({ client, flags, json }) => {
    const response = await callWorkspaceCleanup(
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
      (await callWorkspaceCleanup(client, 'workspaceCleanup.report').then(
        (report) => report.result.nextRunAt === null,
        () => false
      ))
    printResult(response, json, (run) =>
      rulesOff ? NO_WORKSPACE_CLEANUP_RULE_ON : formatWorkspaceCleanupRun(run)
    )
    // Why: the RPC succeeds even when the run fails, so `cleanup run && next` must see the failure.
    const run = response.result
    if (run.error || run.counts.failed > 0 || (run.chatHistory?.failed ?? 0) > 0) {
      process.exitCode = 1
    }
  },
  'workspace cleanup report': async ({ client, json }) => {
    printResult(
      await callWorkspaceCleanup(client, 'workspaceCleanup.report'),
      json,
      formatWorkspaceCleanupReport
    )
  }
}

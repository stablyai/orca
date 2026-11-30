import { randomUUID } from 'node:crypto'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { WORKTREE_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY } from '../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { RuntimeWorktreeCreateResult } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import { renderCommand } from '../orchestration/recovery/orchestration-mutation-recovery'
import {
  recoverableOrchestrationArgs,
  resolveOrchestrationCliExecutable
} from '../orchestration/recovery/orchestration-recovery-command'
import { readRetryRequestFlag } from '../orchestration/recovery/retry-request-flag'
import type { RuntimeClient } from '../runtime/client'
import { isRequestUnsent } from '../runtime/connection/client-error-recovery'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'
import { readReachableCliStatus } from '../runtime/status/reachable-cli-status'
import { callNamingParentEnvironment } from './worktree-parent-environment'
import { withSetupDecisionRecovery } from './worktree-setup-decision-recovery'

const AMBIGUOUS_WORKTREE_CREATE_CODES = new Set([
  'runtime_timeout',
  'runtime_unavailable',
  'remote_runtime_unavailable',
  'invalid_runtime_response'
])

export function readWorktreeCreateRetryRequestFlag(
  flags: Map<string, string | boolean>,
  hasStartupAgent: boolean
): string | undefined {
  const retryRequestId = readRetryRequestFlag(flags)
  if (retryRequestId && hasStartupAgent) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--retry-request cannot be used with --agent; use --retry-launch <operationId> instead.'
    )
  }
  return retryRequestId
}

/** Refuse explicit --retry-request before sending to an older host that would strip clientMutationId and create a duplicate. */
async function verifyWorktreeCreateRetrySupport(client: RuntimeClient): Promise<string | null> {
  const status = await readReachableCliStatus(client)
  const cli = resolveOrchestrationCliExecutable()
  if (!status.result.runtime.reachable) {
    throw new RuntimeClientError(
      'runtime_unavailable',
      `Orca could not verify worktree-create retry support, so no worktree was created. Wait for the host to become reachable and retry, or check \`${cli} worktree ps --json\` first.`,
      { effectsApplied: false, requestSent: false }
    )
  }
  if (
    status.result.runtime.capabilities?.includes(WORKTREE_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY) !==
    true
  ) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      `This Orca host cannot deduplicate --retry-request for worktree create. Nothing was created by this attempt, but the earlier create may still have succeeded; inspect \`${cli} worktree ps --json\` before deciding whether to create a new worktree.`,
      {
        effectsApplied: false,
        requestSent: false,
        requires: WORKTREE_CREATE_IDEMPOTENCY_RUNTIME_CAPABILITY,
        nextSteps: [
          `Check whether the earlier worktree was created with \`${cli} worktree ps --json\`.`,
          'Update Orca on the execution host before relying on --retry-request for worktree create.'
        ]
      }
    )
  }
  return status.result.runtime.runtimeId
}

export async function createWorktreeIdempotently(args: {
  client: RuntimeClient
  create: Record<string, unknown>
  name: string
  flags: ReadonlyMap<string, string | boolean>
  rawArgs?: readonly string[]
  retryRequestId?: string
}): Promise<RuntimeRpcSuccess<RuntimeWorktreeCreateResult>> {
  const preflightRuntimeId = args.retryRequestId
    ? await verifyWorktreeCreateRetrySupport(args.client)
    : undefined
  const clientMutationId = args.retryRequestId ?? randomUUID()
  return withSetupDecisionRecovery(
    callNamingParentEnvironment<RuntimeWorktreeCreateResult>(
      args.client,
      'worktree.create',
      { ...args.create, clientMutationId },
      preflightRuntimeId ? { preflightRuntimeId } : undefined
    ).catch((error: unknown) => {
      throw attachWorktreeCreateRecovery(error, {
        requestId: clientMutationId,
        name: args.name,
        flags: args.flags,
        rawArgs: args.rawArgs
      })
    })
  )
}

export function attachWorktreeCreateRecovery(
  error: unknown,
  recovery: {
    requestId: string
    name: string
    flags: ReadonlyMap<string, string | boolean>
    rawArgs?: readonly string[]
  }
): unknown {
  if (
    !(error instanceof RuntimeClientError) ||
    error instanceof RuntimeRpcFailureError ||
    !AMBIGUOUS_WORKTREE_CREATE_CODES.has(error.code) ||
    isRequestUnsent(error)
  ) {
    return error
  }
  const { requestId, name, flags, rawArgs } = recovery
  const executable = resolveOrchestrationCliExecutable()
  const recoverable = rawArgs ? recoverableOrchestrationArgs(rawArgs) : undefined
  const retryCommand = recoverable
    ? [executable, ...recoverable, '--retry-request', requestId]
    : undefined
  const hasPairingCode = typeof flags.get('pairing-code') === 'string'
  const environment = flags.get('environment')
  const envArgs = typeof environment === 'string' ? ['--environment', environment] : []
  const checkCommand = hasPairingCode
    ? undefined
    : [executable, 'worktree', 'ps', ...envArgs, '--json']
  const nextSteps = [
    `Worktree "${name}" may still finish being created on the host; do not retry without --retry-request ${requestId}.`,
    checkCommand
      ? `Check whether it already exists with: ${renderCommand(checkCommand)}`
      : `Check whether it already exists with \`${executable} worktree ps --json\` against the same host.`,
    retryCommand
      ? `To join the in-flight create or reuse its result without creating a duplicate, rerun: ${renderCommand(retryCommand)}`
      : `To join the in-flight create or reuse its result without creating a duplicate, rerun the exact same command with --retry-request ${requestId}.`
  ]
  const baseMessage = error.message
    .replace(/\s*Restart Orca and try again\./g, '')
    .replace(/\s*Retry the command\./g, '')
    .trim()
  const existingData =
    error.data !== null && typeof error.data === 'object' && !Array.isArray(error.data)
      ? error.data
      : undefined
  return new RuntimeClientError(
    error.code,
    `${baseMessage} Worktree "${name}" may still finish being created on the host; check worktree ps or retry with --retry-request ${requestId}.`,
    {
      ...existingData,
      requestId,
      worktreeCreateOutcome: 'unknown',
      retrySafe: true,
      recovery: {
        requestId,
        disposition: 'outcome_unknown',
        ...(checkCommand ? { checkCommand } : {}),
        ...(retryCommand ? { retryCommand } : {})
      },
      nextSteps
    }
  )
}

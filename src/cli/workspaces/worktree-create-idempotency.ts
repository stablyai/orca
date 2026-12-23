import { randomUUID } from 'node:crypto'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { WORKTREE_CREATE_REPLAY_ONLY_RUNTIME_CAPABILITY } from '../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { RuntimeWorktreeCreateResult } from '../../shared/worktree/catalog/runtime-worktree-contracts'
import { followUpEnvironmentArgs } from '../hosts/remote-server-selection'
import { renderCommand } from '../orchestration/recovery/orchestration-mutation-recovery'
import {
  recoverableOrchestrationArgs,
  resolveOrchestrationCliExecutable
} from '../orchestration/recovery/orchestration-recovery-command'
import { readRetryRequestFlag } from '../orchestration/recovery/retry-request-flag'
import type { RuntimeClient } from '../runtime/client'
import { isRequestUnsent } from '../runtime/connection/client-error-recovery'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'
import { callNamingParentEnvironment } from './worktree-parent-environment'
import { withSetupDecisionRecovery } from './worktree-setup-decision-recovery'

const AMBIGUOUS_WORKTREE_CREATE_CODES = new Set([
  'runtime_timeout',
  'runtime_unavailable',
  'remote_runtime_unavailable',
  'invalid_runtime_response'
])

function readStatusCapabilities(raw: unknown): readonly string[] | null {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return null
  }
  if (!('capabilities' in raw) || raw.capabilities === undefined) {
    return []
  }
  if (
    !Array.isArray(raw.capabilities) ||
    !raw.capabilities.every((item): item is string => typeof item === 'string')
  ) {
    return null
  }
  return raw.capabilities
}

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

function worktreeCheckCommand(
  flags: ReadonlyMap<string, string | boolean>,
  executable = resolveOrchestrationCliExecutable()
): string[] | undefined {
  if (flags.has('pairing-code')) {
    return undefined
  }
  return [executable, 'worktree', 'ps', ...followUpEnvironmentArgs(flags), '--json']
}

export async function createWorktreeIdempotently(args: {
  client: RuntimeClient
  create: Record<string, unknown>
  name: string
  flags: ReadonlyMap<string, string | boolean>
  rawArgs?: readonly string[]
  retryRequestId?: string
}): Promise<RuntimeRpcSuccess<RuntimeWorktreeCreateResult>> {
  const clientMutationId = args.retryRequestId ?? randomUUID()
  const payload = {
    ...args.create,
    clientMutationId,
    ...(args.retryRequestId ? { clientMutationReplayOnly: true as const } : {})
  }
  let dispatched = args.retryRequestId === undefined
  const callOptions = args.retryRequestId
    ? {
        // Gate replay-only support on the same socket/WebSocket so a restarted or older host never runs a fresh create.
        requestSelection: {
          paramsForStatus: (raw: unknown) => {
            const capabilities = readStatusCapabilities(raw)
            if (capabilities === null) {
              throw new RuntimeClientError(
                'invalid_runtime_response',
                'The Orca host returned an invalid status response.',
                { effectsApplied: false, requestSent: false }
              )
            }
            if (!capabilities.includes(WORKTREE_CREATE_REPLAY_ONLY_RUNTIME_CAPABILITY)) {
              const command = worktreeCheckCommand(args.flags)
              const check = command
                ? `\`${renderCommand(command)}\``
                : 'the worktree list on the same paired server'
              throw new RuntimeClientError(
                'incompatible_runtime',
                `This Orca host cannot enforce replay-only --retry-request for worktree create. This attempt created nothing. The earlier create may still have succeeded. Check ${check} before starting a new one.`,
                {
                  effectsApplied: false,
                  requestSent: false,
                  requires: WORKTREE_CREATE_REPLAY_ONLY_RUNTIME_CAPABILITY,
                  nextSteps: [
                    `Check ${check} for the earlier worktree.`,
                    'Update Orca on the execution host before relying on --retry-request for worktree create.'
                  ]
                }
              )
            }
            return payload
          },
          onDispatch: () => {
            dispatched = true
          }
        }
      }
    : undefined
  return withSetupDecisionRecovery(
    callNamingParentEnvironment<RuntimeWorktreeCreateResult>(
      args.client,
      'worktree.create',
      payload,
      callOptions
    ).catch((error: unknown) => {
      if (!dispatched) {
        throw error
      }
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
  const checkCommand = worktreeCheckCommand(flags, executable)
  const nextSteps = [
    `Worktree "${name}" may still finish being created on the host; do not start a fresh create without checking first.`,
    checkCommand
      ? `Check whether it already exists with: ${renderCommand(checkCommand)}`
      : 'Run worktree ps --json with the same pairing code to check whether it already exists.',
    retryCommand
      ? `To join the in-flight create or replay its result without creating a duplicate, rerun: ${renderCommand(retryCommand)} (if it reports retry_not_replayable, check worktree ps before starting a fresh create).`
      : `To join the in-flight create or replay its result without creating a duplicate, rerun the exact same command with --retry-request ${requestId} (if it reports retry_not_replayable, check worktree ps before starting a fresh create).`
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
        replayOnly: true,
        ...(checkCommand ? { checkCommand } : {}),
        ...(retryCommand ? { retryCommand } : {})
      },
      nextSteps
    }
  )
}

import { randomUUID } from 'node:crypto'
import type { RuntimeRpcSuccess } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import { FOLDER_WORKSPACE_CREATE_REPLAY_ONLY_RUNTIME_CAPABILITY } from '../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { FolderWorkspaceCreateResult } from '../../shared/folder-workspaces/folder-workspace-create'
import {
  recoverableOrchestrationArgs,
  resolveOrchestrationCliExecutable
} from '../orchestration/recovery/orchestration-recovery-command'
import { renderCommand } from '../orchestration/recovery/orchestration-mutation-recovery'
import { readRetryRequestFlag } from '../orchestration/recovery/retry-request-flag'
import type { RuntimeClient } from '../runtime/client'
import { isRequestUnsent } from '../runtime/connection/client-error-recovery'
import { RuntimeClientError, RuntimeRpcFailureError } from '../runtime/connection/types'

const AMBIGUOUS_CODES = new Set([
  'runtime_timeout',
  'runtime_unavailable',
  'remote_runtime_unavailable',
  'invalid_runtime_response'
])

function readCapabilities(value: unknown): string[] | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const capabilities = 'capabilities' in value ? value.capabilities : undefined
  if (capabilities === undefined) {
    return []
  }
  return Array.isArray(capabilities) && capabilities.every((item) => typeof item === 'string')
    ? capabilities
    : null
}

export async function createFolderWorkspaceIdempotently(args: {
  client: RuntimeClient
  params: Record<string, unknown>
  rawArgs?: readonly string[]
  retryRequestId?: string
}): Promise<RuntimeRpcSuccess<FolderWorkspaceCreateResult>> {
  const requestId = args.retryRequestId ?? randomUUID()
  const params = {
    ...args.params,
    clientMutationId: requestId,
    ...(args.retryRequestId ? { clientMutationReplayOnly: true } : {})
  }
  let dispatched = args.retryRequestId === undefined
  const requestSelection = args.retryRequestId
    ? {
        paramsForStatus: (raw: unknown) => {
          const capabilities = readCapabilities(raw)
          if (capabilities === null) {
            throw new RuntimeClientError(
              'invalid_runtime_response',
              'The Orca host returned an invalid status response.',
              { effectsApplied: false, requestSent: false }
            )
          }
          if (!capabilities.includes(FOLDER_WORKSPACE_CREATE_REPLAY_ONLY_RUNTIME_CAPABILITY)) {
            throw new RuntimeClientError(
              'incompatible_runtime',
              'This Orca host cannot enforce replay-only folder workspace create retries. Update Orca on the host before retrying; the earlier create may have succeeded.',
              { effectsApplied: false, requestSent: false }
            )
          }
          return params
        },
        onDispatch: () => {
          dispatched = true
        }
      }
    : undefined
  return args.client
    .call<FolderWorkspaceCreateResult>('folderWorkspace.create', params, { requestSelection })
    .catch((error: unknown) => {
      if (!dispatched) {
        throw error
      }
      throw attachFolderWorkspaceCreateRecovery(error, {
        requestId,
        rawArgs: args.rawArgs
      })
    })
}

export function attachFolderWorkspaceCreateRecovery(
  error: unknown,
  args: { requestId: string; rawArgs?: readonly string[] }
): unknown {
  if (
    !(error instanceof RuntimeClientError) ||
    error instanceof RuntimeRpcFailureError ||
    !AMBIGUOUS_CODES.has(error.code) ||
    isRequestUnsent(error)
  ) {
    return error
  }
  const executable = resolveOrchestrationCliExecutable()
  const recoverable = args.rawArgs ? recoverableOrchestrationArgs(args.rawArgs) : undefined
  const retryCommand = recoverable
    ? [executable, ...recoverable, '--retry-request', args.requestId]
    : undefined
  const nextSteps = [
    'The folder workspace may already have been created on the host; do not start another create yet.',
    retryCommand
      ? `Replay the original create without creating a duplicate: ${renderCommand(retryCommand)}`
      : `Rerun the exact same command with --retry-request ${args.requestId} to replay its result without creating a duplicate.`
  ]
  const existingData =
    error.data !== null && typeof error.data === 'object' && !Array.isArray(error.data)
      ? error.data
      : undefined
  return new RuntimeClientError(
    error.code,
    `${error.message} Folder workspace create outcome is unknown; retry with --retry-request ${args.requestId}.`,
    {
      ...existingData,
      requestId: args.requestId,
      folderWorkspaceCreateOutcome: 'unknown',
      retrySafe: true,
      recovery: {
        requestId: args.requestId,
        disposition: 'outcome_unknown',
        replayOnly: true,
        ...(retryCommand ? { retryCommand } : {})
      },
      nextSteps
    }
  )
}

export function readFolderWorkspaceCreateRetryRequestFlag(
  flags: Map<string, string | boolean>
): string | undefined {
  return readRetryRequestFlag(flags)
}

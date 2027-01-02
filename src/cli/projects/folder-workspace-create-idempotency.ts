import { randomUUID } from 'node:crypto'
import { CLI_GLOBAL_VALUE_FLAGS, findCliCommandIndex } from '#shared/cli/cli-argument-boundary'
import type { RuntimeRpcSuccess } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { FOLDER_WORKSPACE_CREATE_REPLAY_ONLY_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/worktree-runtime-capabilities'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { RpcSendParams } from '#shared/rpc-contract/rpc-send-params'
import {
  appendRetryRequestArgs,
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
  params: RpcSendParams<'folderWorkspace.create'>
  resolvedProjectGroupId: string
  rawArgs?: readonly string[]
  retryRequestId?: string
}): Promise<RuntimeRpcSuccess<RpcResultByMethod['folderWorkspace.create']>> {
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
    .call('folderWorkspace.create', params, { requestSelection })
    .catch((error: unknown) => {
      if (!dispatched) {
        throw error
      }
      throw attachFolderWorkspaceCreateRecovery(error, {
        requestId,
        resolvedProjectGroupId: args.resolvedProjectGroupId,
        rawArgs: args.rawArgs
      })
    })
}

export function attachFolderWorkspaceCreateRecovery(
  error: unknown,
  args: { requestId: string; resolvedProjectGroupId: string; rawArgs?: readonly string[] }
): unknown {
  if (
    !(error instanceof RuntimeClientError) ||
    (error instanceof RuntimeRpcFailureError && error.code !== 'remote_runtime_unavailable') ||
    !AMBIGUOUS_CODES.has(error.code) ||
    isRequestUnsent(error)
  ) {
    return error
  }
  const executable = resolveOrchestrationCliExecutable()
  const recoverable = args.rawArgs ? recoverableOrchestrationArgs(args.rawArgs) : undefined
  const replayArgs = recoverable
    ? replaceProjectGroupSelector(recoverable, args.resolvedProjectGroupId)
    : undefined
  const retryCommand = replayArgs
    ? [executable, ...appendRetryRequestArgs(replayArgs, args.requestId)]
    : undefined
  const nextSteps = [
    'The folder workspace may already have been created on the host; do not start another create yet.',
    retryCommand
      ? `Replay the original create without creating a duplicate: ${renderCommand(retryCommand)}`
      : `Rerun the same command with --project-group ${args.resolvedProjectGroupId} and --retry-request ${args.requestId} to replay its result without creating a duplicate.`
  ]
  const existingData =
    error.data !== null && typeof error.data === 'object' && !Array.isArray(error.data)
      ? error.data
      : undefined
  return new RuntimeClientError(
    error.code,
    `${error.message} Folder workspace create outcome is unknown; retry with --project-group ${args.resolvedProjectGroupId} and --retry-request ${args.requestId}.`,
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

function replaceProjectGroupSelector(
  args: readonly string[],
  projectGroupId: string
): string[] | undefined {
  const result = [...args]
  const commandIndex = findCliCommandIndex(
    result,
    [['folder-workspace', 'create']],
    CLI_GLOBAL_VALUE_FLAGS
  )
  let replaced = false
  for (let index = 0; index < result.length; index += 1) {
    const argument = result[index]
    if (argument === '--project-group') {
      const value = result[index + 1]
      if (value !== undefined && !value.startsWith('--') && index + 1 !== commandIndex) {
        result[index + 1] = projectGroupId
        index += 1
        replaced = true
      }
    } else if (argument?.startsWith('--project-group=')) {
      result[index] = `--project-group=${projectGroupId}`
      replaced = true
    }
  }
  return replaced ? result : undefined
}

export function readFolderWorkspaceCreateRetryRequestFlag(
  flags: Map<string, string | boolean>
): string | undefined {
  return readRetryRequestFlag(flags)
}

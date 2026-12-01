import { indexedAiVaultHostReader } from '../../../shared/ai-vault/sync/session-index'
import { aiVaultScanIssueText } from '../../../shared/ai-vault/scanning/ai-vault-scan-issue-copy'
import { AiVaultChatForkSourceSchema } from '../../../shared/ai-vault/contracts/ai-vault-chat-fork-contract'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import {
  AI_VAULT_AGENTS,
  AI_VAULT_SCOPE_PATHS_MAX_COUNT,
  boundedAiVaultScopeArgs,
  type AiVaultListArgs,
  type AiVaultListResult,
  type AiVaultSession
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import {
  listEnvironments,
  resolveEnvironment
} from '../../../shared/remote-runtime/host-store/runtime-environment-store'
import { callRuntimeEnvironment } from '../../ipc/runtime-environments/requests/runtime-environment-transport-routing'
import type {
  AiVaultPrepareSessionResumeRequest,
  AiVaultPrepareSessionResumeResult
} from '../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import type {
  AiVaultSessionTitlesArgs,
  AiVaultSessionTitlesResult
} from '../../../shared/ai-vault/contracts/ai-vault-session-title'
import { parseAiVaultListResult } from '../listing/session-list-result-validation'
import { parseAiVaultSessionTitlesResult } from '../session-titles/session-title-result-validation'
import { isGatedOffWslHost } from '../../wsl/host-lifecycle/wsl-host-gate'
import type {
  AiVaultDeleteSessionArgs,
  AiVaultDeleteSessionResult
} from '../../../shared/ai-vault/contracts/ai-vault-session-deletion'
import {
  readRuntimeAiVaultDeleteSessionResponse,
  runtimeAiVaultDeleteSessionParams
} from '../../../shared/ai-vault/contracts/ai-vault-runtime-session-delete'
import type { RuntimeAiVaultHostInfo, RuntimeAiVaultScanOptions } from './ai-vault-runtime-scan'

// Zod strips undeclared keys; keep the repinned home so resume uses the correct account.
const aiVaultPrepareSessionResumeResultSchema = lazyZodSchema(() =>
  z.object({
    useRealCodexHome: z.boolean(),
    cliForkSource: AiVaultChatForkSourceSchema.optional(),
    substituteCodexHome: z.string().optional(),
    forkedSession: z
      .object({
        sessionId: z.string(),
        agent: z.enum(AI_VAULT_AGENTS),
        filePath: z.string().optional()
      })
      .optional()
  })
)

export async function getSavedRuntimeAiVaultHostInfos(
  userDataPath: string
): Promise<readonly RuntimeAiVaultHostInfo[]> {
  return (await listEnvironments(userDataPath))
    .filter((environment) => !isGatedOffWslHost(environment))
    .map((environment) => ({
      environmentId: environment.id,
      executionHostId: toRuntimeExecutionHostId(environment.id),
      ...(environment.connectionDependency
        ? { connectionDependency: environment.connectionDependency }
        : {})
    }))
}

const readIndexedHost = indexedAiVaultHostReader()

export async function scanRuntimeAiVaultSessions(
  userDataPath: string,
  environmentId: string,
  args: AiVaultListArgs,
  options: RuntimeAiVaultScanOptions = {}
): Promise<AiVaultListResult> {
  const executionHostId = toRuntimeExecutionHostId(environmentId)
  // Captured before the call: a re-pair mid-scan leaves rows fenced to the older pairing, never the newer.
  const pairingRevision = await savedPairingRevision(userDataPath, environmentId)
  try {
    const result = await readIndexedHost(
      JSON.stringify([userDataPath, executionHostId, pairingRevision]),
      args,
      async (optionsForHost) => {
        const response = await callRuntimeEnvironment(
          userDataPath,
          environmentId,
          'aiVault.listSessions',
          {
            includeAntigravityIdeSessions: optionsForHost.includeAntigravityIdeSessions,
            limit: optionsForHost.limit,
            unlimited: optionsForHost.unlimited,
            force: optionsForHost.force,
            sessionIndex: optionsForHost.sessionIndex,
            ...(optionsForHost.afterFingerprint !== undefined
              ? { afterFingerprint: optionsForHost.afterFingerprint }
              : {}),
            // Cap paths for older hosts too; omitted scope paths lose deep-history coverage, not recent sessions.
            ...boundedAiVaultScopeArgs(optionsForHost.scopePaths, optionsForHost.scopeOnly),
            executionHostId
          },
          options.timeoutMs,
          undefined,
          undefined,
          { signal: options.signal, responseTimeoutMs: options.responseTimeoutMs }
        )
        if (!response.ok) {
          throw new Error(response.error.message)
        }
        try {
          return parseAiVaultListResult(response.result)
        } catch (error) {
          if (optionsForHost.sessionIndex) {
            return null
          }
          throw error
        }
      }
    )
    if (
      result.fingerprint &&
      result.fingerprint === args.afterFingerprint &&
      !args.force &&
      !result.issues.length
    ) {
      return {
        sessions: [],
        issues: [],
        scannedAt: result.scannedAt,
        fingerprint: result.fingerprint,
        unchanged: true,
        sessionIndex: result.sessionIndex
      }
    }
    const stamped = withRuntimeExecutionHost(result, executionHostId, pairingRevision)
    if (!args.scopePaths || args.scopePaths.length <= AI_VAULT_SCOPE_PATHS_MAX_COUNT) {
      return stamped
    }
    return {
      ...stamped,
      issues: [
        ...stamped.issues,
        {
          executionHostId,
          agent: 'codex',
          kind: 'scope',
          path: environmentId,
          ...aiVaultScanIssueText('scopePathsTruncated', {
            params: { limit: AI_VAULT_SCOPE_PATHS_MAX_COUNT }
          })
        }
      ]
    }
  } catch (error) {
    return runtimeScanIssueResult({
      executionHostId,
      environmentId,
      message: error instanceof Error ? error.message : 'Invalid Session History response'
    })
  }
}

export async function resolveRuntimeAiVaultSessionTitles(
  userDataPath: string,
  environmentId: string,
  args: AiVaultSessionTitlesArgs
): Promise<AiVaultSessionTitlesResult> {
  const response = await callRuntimeEnvironment(
    userDataPath,
    environmentId,
    'aiVault.resolveSessionTitles',
    { requests: args.requests }
  )
  if (response.ok !== true) {
    return { titles: [] }
  }
  try {
    return parseAiVaultSessionTitlesResult(response.result)
  } catch {
    return { titles: [] }
  }
}

export async function prepareRuntimeAiVaultSessionResume(
  userDataPath: string,
  environmentId: string,
  args: AiVaultPrepareSessionResumeRequest
): Promise<AiVaultPrepareSessionResumeResult> {
  const response = await callRuntimeEnvironment(
    userDataPath,
    environmentId,
    'aiVault.prepareSessionResume',
    args
  )
  if (response.ok !== true) {
    if (
      response.error.code === 'method_not_found' &&
      response.error.message === 'Unknown method: aiVault.prepareSessionResume'
    ) {
      // Electron drops custom error fields; preserve this compatibility verdict in the message.
      throw new Error('aiVault.prepareSessionResume: method_not_found')
    }
    throw new Error(response.error.message)
  }
  const parsed = aiVaultPrepareSessionResumeResultSchema.safeParse(response.result)
  if (!parsed.success) {
    throw new Error(
      `Invalid aiVault.prepareSessionResume response: ${parsed.error.issues[0]?.message ?? 'unexpected result shape'}`
    )
  }
  return parsed.data
}

/** The owning host validates and deletes; a host without the RPC asks for an update instead. */
export async function deleteRuntimeAiVaultSession(
  userDataPath: string,
  environmentId: string,
  args: AiVaultDeleteSessionArgs
): Promise<AiVaultDeleteSessionResult> {
  const response = await callRuntimeEnvironment(
    userDataPath,
    environmentId,
    'aiVault.deleteSession',
    runtimeAiVaultDeleteSessionParams(args),
    undefined,
    args.expectedEnvironmentPairingRevision
  )
  return readRuntimeAiVaultDeleteSessionResponse(response, args.agent)
}

async function savedPairingRevision(
  userDataPath: string,
  environmentId: string
): Promise<number | undefined> {
  try {
    const environment = await resolveEnvironment(userDataPath, environmentId)
    return environment.pairingRevision ?? environment.createdAt
  } catch {
    return undefined
  }
}

function withRuntimeExecutionHost(
  result: AiVaultListResult,
  executionHostId: `runtime:${string}`,
  pairingRevision: number | undefined
): AiVaultListResult {
  return {
    sessions: result.sessions.map((session) =>
      retagRuntimeSession(session, executionHostId, pairingRevision)
    ),
    ...(result.hiddenRowCount ? { hiddenRowCount: result.hiddenRowCount } : {}),
    issues: result.issues.map((issue) => ({ ...issue, executionHostId })),
    scannedAt: result.scannedAt,
    ...(result.fingerprint ? { fingerprint: result.fingerprint } : {}),
    ...(result.unchanged ? { unchanged: true as const } : {}),
    ...(result.sessionIndex
      ? {
          sessionIndex: {
            ...result.sessionIndex,
            project: { ...result.sessionIndex.project, hostId: executionHostId }
          }
        }
      : {})
  }
}

function retagRuntimeSession(
  session: AiVaultSession,
  executionHostId: `runtime:${string}`,
  pairingRevision: number | undefined
): AiVaultSession {
  // The caller selects the scanned host; a transport peer cannot supply trusted execution IDs or pairings.
  const { hostPairingRevision: _untrusted, ...rest } = session
  return {
    ...rest,
    executionHostId,
    id: `${executionHostId}:${session.agent}:${session.sessionId}:${session.filePath}`,
    ...(pairingRevision !== undefined ? { hostPairingRevision: pairingRevision } : {})
  }
}

function runtimeScanIssueResult(args: {
  executionHostId: `runtime:${string}`
  environmentId: string
  message: string
}): AiVaultListResult {
  return {
    sessions: [],
    issues: [
      {
        executionHostId: args.executionHostId,
        agent: 'codex',
        kind: 'host',
        path: args.environmentId,
        message: args.message
      }
    ],
    scannedAt: new Date().toISOString()
  }
}

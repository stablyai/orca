import { aiVaultScanIssueText } from '../../../shared/ai-vault/scanning/ai-vault-scan-issue-copy'
import { AiVaultChatForkSourceSchema } from '../../../shared/ai-vault/contracts/ai-vault-chat-fork-contract'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { AiVaultAgentSchema } from '../../../shared/ai-vault/contracts/ai-vault-agent-schema'
import {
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
import { pairingEnvironmentId } from '../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { callRuntimeEnvironment } from '../../runtime/environments/requests/runtime-environment-transport-routing'
import {
  AI_VAULT_COPY_COMMAND_TIMEOUT_MS,
  runtimeAiVaultResumeParams,
  type AiVaultPrepareSessionResumeRequest,
  type AiVaultPrepareSessionResumeResult
} from '../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import type {
  AiVaultSessionTitlesArgs,
  AiVaultSessionTitlesResult
} from '../../../shared/ai-vault/contracts/ai-vault-session-title'
import { parseAiVaultListResult } from '../listing/session-list-result-validation'
import { throwIfAiVaultScanCancelled } from '../scan-lifecycle/ai-vault-scan-cancellation'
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
import { yieldToEventLoop } from '#shared/concurrency/event-loop-yield'
import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'

// Zod strips undeclared keys; keep the repinned home so resume uses the correct account.
const aiVaultPrepareSessionResumeResultSchema = lazyZodSchema(() =>
  z.object({
    useRealCodexHome: z.boolean(),
    cliForkSource: AiVaultChatForkSourceSchema.optional(),
    substituteCodexHome: z.string().optional(),
    installedAgentCommand: z.string().optional(),
    forkedSession: z
      .object({
        sessionId: z.string(),
        agent: AiVaultAgentSchema,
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

export async function scanRuntimeAiVaultSessions(
  userDataPath: string,
  environmentId: string,
  args: AiVaultListArgs,
  options: RuntimeAiVaultScanOptions = {}
): Promise<AiVaultListResult> {
  const executionHostId = toRuntimeExecutionHostId(environmentId)
  // Captured before the call: a re-pair mid-scan leaves rows fenced to the older pairing, never the newer.
  const pairingRevision = await savedPairingRevision(userDataPath, environmentId)
  const boundedScope = boundedAiVaultScopeArgs(args.scopePaths, args.scopeOnly)
  const response = await callRuntimeEnvironment(
    userDataPath,
    environmentId,
    'aiVault.listSessions',
    {
      includeAntigravityIdeSessions: args.includeAntigravityIdeSessions,
      includeArchived: args.includeArchived,
      limit: args.limit,
      unlimited: args.unlimited,
      force: args.force,
      ...(args.afterFingerprint !== undefined ? { afterFingerprint: args.afterFingerprint } : {}),
      // Cap paths for older hosts too; omitted scope paths lose deep-history coverage, not recent sessions.
      ...boundedScope,
      ...(boundedScope.scopeOnly === true && args.scopeWorkspaceId
        ? {
            scopeWorkspaceId: args.scopeWorkspaceId,
            ...(args.scopeWorkspacePriorIds?.length
              ? { scopeWorkspacePriorIds: args.scopeWorkspacePriorIds }
              : {}),
            ...(args.scopeWorkspaceSharesPath === true ? { scopeWorkspaceSharesPath: true } : {})
          }
        : {}),
      executionHostId
    },
    options.timeoutMs,
    undefined,
    undefined,
    {
      signal: options.signal,
      responseTimeoutMs: options.responseTimeoutMs,
      // An automatic refresh is a poll: an idle host is never woken or kept awake by it.
      ...(options.background === true ? { background: true } : {}),
      // A person's own list (Refresh, a host pick) may start a host Orca stopped idle.
      ...(options.background !== true && options.wake === true ? { wake: true } : {})
    }
  )
  if (response.ok === true) {
    try {
      const parsed = await parseAiVaultListResult(response.result, options.signal)
      if (parsed.unchanged) {
        if (parsed.fingerprint !== args.afterFingerprint) {
          throw new Error('Unchanged response did not match the requested fingerprint')
        }
        return parsed
      }
      const result = withRuntimeExecutionHost(parsed, executionHostId, pairingRevision)
      // The caller copies the list to the renderer in one block: give that its own turn.
      await yieldToEventLoop()
      throwIfAiVaultScanCancelled(options.signal)
      if (!args.scopePaths || args.scopePaths.length <= AI_VAULT_SCOPE_PATHS_MAX_COUNT) {
        return result
      }
      return {
        ...result,
        issues: [
          ...result.issues,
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
      throwIfAiVaultScanCancelled(options.signal)
      return runtimeScanIssueResult({
        executionHostId,
        environmentId,
        message: `Invalid aiVault.listSessions response: ${
          error instanceof Error ? error.message : 'unexpected result shape'
        }`
      })
    }
  }
  return runtimeScanIssueResult({
    executionHostId,
    environmentId,
    message: response.error.message
  })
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
    { requests: args.requests },
    undefined,
    undefined,
    undefined,
    // Tab titles sync on their own: a poll, never a use or wake of an idle host.
    { background: true }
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
  const copying = 'copyCommandOnly' in args
  if (copying && args.hostPairingRevision === undefined) {
    return { useRealCodexHome: false }
  }
  const response = await callRuntimeEnvironment(
    userDataPath,
    environmentId,
    'aiVault.prepareSessionResume',
    runtimeAiVaultResumeParams(args),
    copying ? AI_VAULT_COPY_COMMAND_TIMEOUT_MS : undefined,
    copying ? args.hostPairingRevision : undefined,
    undefined,
    // A resume may start an idle host. A clipboard lookup must not.
    copying ? { observeOnly: true } : { wake: true, personAsked: true }
  )
  if (response.ok !== true) {
    if (
      isMethodMissing(response.error, HOSTS_BEFORE.v1_4_149) &&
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
    args.expectedEnvironmentPairingRevision,
    undefined,
    // Only a person deletes a session, after confirming: it may start a host Orca stopped idle.
    { wake: true, personAsked: true }
  )
  return readRuntimeAiVaultDeleteSessionResponse(response, args.agent)
}

async function savedPairingRevision(
  userDataPath: string,
  environmentId: string
): Promise<number | undefined> {
  try {
    const environment = await resolveEnvironment(userDataPath, pairingEnvironmentId(environmentId))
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
    ...(result.fingerprint ? { fingerprint: result.fingerprint } : {})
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

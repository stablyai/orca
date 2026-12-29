import { desktopLinks, resolveDesktopParents } from './claude-desktop-parents'
import { agentSessionProviderHandleChainHead } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { scanLocalAiVaultSessionsAsIssue } from './ai-vault-local-scan'
import {
  captureRuntimeAiVaultProjectionDependency,
  type AiVaultProjectionDependency
} from './ai-vault-projection-dependency'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type {
  AiVaultScanPartialSessionsUpdate,
  AiVaultScanProgressUpdate
} from '../../../shared/ai-vault/scanning/ai-vault-scan-progress'
import type { AiVaultSessionPathRemover } from '../../ai-vault/deletion/session-delete'
import { configureAiVaultSessionSources } from '../../ai-vault/discovery/ai-vault-scan-roots'
import { resetAiVaultSessionListCacheForTests } from '../../ai-vault/listing/cached-session-list'
import type { AiVaultSessionSources } from '../../ai-vault/discovery/ai-vault-scan-roots'
import { deleteAiVaultSession, registerAiVaultDeleteHandler } from './ai-vault-delete'
import { listAiVaultSubagentSessions } from './ai-vault-subagent-list'
import {
  aiVaultScanIssueResult,
  cancelledAiVaultListResult,
  mergeAiVaultListResults
} from '../../ai-vault/listing/session-list-results'
import type { AiVaultDeleteSessionArgs } from '../../../shared/ai-vault/contracts/ai-vault-session-deletion'

import {
  AI_VAULT_SCOPE_PATHS_MAX_COUNT,
  AI_VAULT_SINGLE_HOST_LIST_TIMEOUT_MS,
  isAiVaultScanCancelledError,
  type AiVaultFirstUserPromptArgs,
  type AiVaultListArgs,
  type AiVaultListResult,
  type AiVaultSubagentListArgs,
  type AiVaultSubagentListResult
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import { handleAiVaultGetFirstUserPrompt } from '../../ai-vault/prompts/session-first-user-prompt-handler'
import { registerAiVaultResumeHandler, type AiVaultResumeHandlerOptions } from './ai-vault-resume'
import {
  LOCAL_EXECUTION_HOST_ID,
  isNativeLocalLocation,
  parseRoutableExecutionHostId,
  requestedExecutionHostScope,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { createSenderScopedRequestCancellations } from '../renderer-requests/sender-scoped-request-cancellation'
import { discoverAiVaultHosts, type AiVaultHostDiscoveryResult } from './ai-vault-host-discovery'
import {
  scanRuntimeAiVaultSessions,
  type RuntimeAiVaultHostInfo,
  type RuntimeAiVaultScanner
} from '../../ai-vault/runtime-hosts/ai-vault-runtime-scan'
import {
  createAiVaultListScanCoordinator,
  invalidateAiVaultHostLegCache,
  resetAiVaultHostLegCacheForTests,
  scanHostLegWithCache
} from './ai-vault-host-leg-cache'
import { requestedAiVaultSessionDepth } from '../../../shared/ai-vault/scanning/ai-vault-session-depth'
import type {
  AiVaultSessionTitlesArgs,
  AiVaultSessionTitlesResult
} from '../../../shared/ai-vault/contracts/ai-vault-session-title'
import { aiVaultListKeyFlags } from '../../../shared/ai-vault/scanning/ai-vault-local-scan-key'
import {
  resolveAiVaultSessionTitlesByHost,
  type RuntimeAiVaultSessionTitleResolver
} from './ai-vault-session-title-routing'
import {
  OPENS_EVERY_STRUCTURED_CHAT,
  projectStructuredAiVaultSessions
} from '../../ai-vault/structured-sessions/structured-session-ownership'
import { allHostsRuntimeScanTimeoutMs } from './ai-vault-all-host-timeouts'
import { registerAiVaultScanProgressBroadcast } from './ai-vault-scan-progress-broadcast'
import { englishTranslate } from '../../../shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../../runtime/construction/runtime-desktop-surface'

type AiVaultHandlerOptions = AiVaultSessionSources &
  AiVaultResumeHandlerOptions & {
    getUserDataPath?: () => string
    removePath?: AiVaultSessionPathRemover
    broadcastScanProgress?: (update: AiVaultScanProgressUpdate) => void
    broadcastScanPartialSessions?: (update: AiVaultScanPartialSessionsUpdate) => void
    getActiveRuntimeAiVaultHostInfos?: () =>
      | readonly RuntimeAiVaultHostInfo[]
      | Promise<readonly RuntimeAiVaultHostInfo[]>
    scanRuntimeAiVaultSessions?: RuntimeAiVaultScanner
    resolveRuntimeAiVaultSessionTitles?: RuntimeAiVaultSessionTitleResolver
  }

type AiVaultScanHostScope =
  | { scope: ExecutionHostId }
  | { scope: 'all'; runtimeHosts: AiVaultHostDiscoveryResult<RuntimeAiVaultHostInfo> }

let scanCoordinator = createAiVaultListScanCoordinator()
let handlerOptions: AiVaultHandlerOptions = {}
const listCancellations = createSenderScopedRequestCancellations()
// Keep IPC and test deletion wired to this module's multi-host cache.
const aiVaultDeleteDeps = {
  invalidateMultiHostListCache: invalidateAiVaultHostLegCache
}

const resolveAiVaultSessionTitles = (
  args: AiVaultSessionTitlesArgs
): Promise<AiVaultSessionTitlesResult> =>
  resolveAiVaultSessionTitlesByHost(args, handlerOptions.resolveRuntimeAiVaultSessionTitles)

async function listAiVaultSessions(
  args?: AiVaultListArgs,
  options: { signal?: AbortSignal } = {}
): Promise<AiVaultListResult> {
  const executionHostScope = requestedExecutionHostScope(args?.executionHostScope)
  const hostScope: AiVaultScanHostScope =
    executionHostScope === 'all'
      ? { scope: executionHostScope, runtimeHosts: await getActiveRuntimeAiVaultHostInfosResult() }
      : { scope: executionHostScope }
  const parsedHost = parseRoutableExecutionHostId(executionHostScope)
  const dependency = await captureRuntimeAiVaultProjectionDependency(
    hostScope.scope === 'all'
      ? hostScope.runtimeHosts.hostInfos.map((host) => host.environmentId)
      : parsedHost?.kind === 'runtime'
        ? [parsedHost.environmentId]
        : [],
    handlerOptions.getUserDataPath
  )
  // Canonicalize bounded workspace sets so equivalent scopes share a scan.
  const scopePaths = args?.scopePaths ?? []
  const key = JSON.stringify({
    scopePaths:
      scopePaths.length <= AI_VAULT_SCOPE_PATHS_MAX_COUNT
        ? [...new Set(scopePaths)].sort()
        : scopePaths,
    executionHostScope,
    ...aiVaultListKeyFlags(args)
  })
  const depth = requestedAiVaultSessionDepth(args)
  const afterFingerprint = parsedHost?.kind === 'runtime' ? args?.afterFingerprint : undefined
  const poll = args?.background === true ? true : args?.wake === true ? 'wake' : undefined
  // Why: every renderer request carries its own cancellation signal, so
  // coalescing has to survive them — the coordinator hands all same-key callers
  // one scan and only aborts it once every one of them has cancelled.
  return scanCoordinator
    .run({
      // A person's list never joins an automatic refresh's scan, which an idle host refuses.
      key: JSON.stringify({ key, depth, afterFingerprint, projection: dependency.key, poll }),
      force: args?.force,
      signal: options.signal,
      start: (scanSignal) => {
        const scan = () =>
          scanAiVaultSessionsByHostScope(args, hostScope, scanSignal, key, dependency)
        if (executionHostScope === LOCAL_EXECUTION_HOST_ID) {
          return scan()
        }
        return scanHostLegWithCache({
          cacheKey: key,
          dependency,
          depth,
          scopePaths,
          force: args?.force === true,
          afterFingerprint,
          scan
        })
      }
    })
    .finally(dependency.release)
}

async function scanAiVaultSessionsByHostScope(
  args: AiVaultListArgs | undefined,
  hostScope: AiVaultScanHostScope,
  signal?: AbortSignal,
  cacheKey = '',
  dependency?: AiVaultProjectionDependency
): Promise<AiVaultListResult> {
  const depth = requestedAiVaultSessionDepth(args)
  const scopePaths = args?.scopePaths ?? []
  if (hostScope.scope === LOCAL_EXECUTION_HOST_ID) {
    return scanLocalAiVaultSessionsAsIssue(args, signal)
  }
  if (hostScope.scope === 'all') {
    const { runtimeHosts } = hostScope
    const runtimeResults = runtimeHosts.issue ? [runtimeHosts.issue] : []
    const scannedResults = await Promise.all([
      scanLocalAiVaultSessionsAsIssue(args, signal),
      ...runtimeHosts.hostInfos.map((hostInfo) =>
        scanHostLegWithCache({
          cacheKey: `${cacheKey}|${hostInfo.executionHostId}`,
          dependency: dependency?.forHost(hostInfo.environmentId),
          depth,
          scopePaths,
          force: args?.force === true,
          scan: () =>
            scanRuntimeAiVaultSessions({
              hostInfo,
              scanner: handlerOptions.scanRuntimeAiVaultSessions,
              // "All hosts" is no person's ask of any one host, so it never wakes one.
              listArgs: args
                ? { ...args, afterFingerprint: undefined, wake: undefined }
                : undefined,
              options: {
                signal,
                timeoutMs: allHostsRuntimeScanTimeoutMs(hostInfo)
              }
            })
        })
      )
    ])
    return mergeAiVaultListResults(
      [...scannedResults, ...runtimeResults],
      args?.limit,
      args?.unlimited,
      scopePaths
    )
  }

  const executionHostScope = hostScope.scope
  const parsed = parseRoutableExecutionHostId(executionHostScope)
  if (parsed?.kind === 'runtime') {
    return scanRuntimeAiVaultSessions({
      hostInfo: {
        environmentId: parsed.environmentId,
        executionHostId: toRuntimeExecutionHostId(parsed.environmentId)
      },
      scanner: handlerOptions.scanRuntimeAiVaultSessions,
      listArgs: args,
      options: { signal, responseTimeoutMs: AI_VAULT_SINGLE_HOST_LIST_TIMEOUT_MS }
    })
  }

  const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
  return aiVaultScanIssueResult({
    executionHostId: executionHostScope,
    path: executionHostScope,
    message: translate(
      'auto.web.webPreloadApi.aiVaultUnavailableForHost',
      'Agent Session History is not available for this execution host.'
    )
  })
}

export async function getActiveRuntimeAiVaultHostInfosResult(): Promise<
  AiVaultHostDiscoveryResult<RuntimeAiVaultHostInfo>
> {
  const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
  return discoverAiVaultHosts(() => handlerOptions.getActiveRuntimeAiVaultHostInfos?.() ?? [], {
    path: 'runtime environments',
    fallbackMessage: translate(
      'aiVault.errors.runtimeHostsUnavailable',
      'Runtime hosts are unavailable.'
    )
  })
}

export function registerAiVaultHandlers(
  options: AiVaultHandlerOptions,
  ipc: IpcHandleRegistrar
): void {
  handlerOptions = options
  // Configure the same source/cache instance used by runtime RPC and headless serve.
  configureAiVaultSessionSources(options)
  ipc.handle('aiVault:listSessions', async (event, args?: AiVaultListArgs) => {
    const requestToken =
      typeof args?.requestToken === 'string' && args.requestToken.length <= 128
        ? args.requestToken
        : undefined
    const controller = listCancellations.begin(event, requestToken)
    try {
      await handlerOptions.ensureStructuredSessionOwnership?.()
      const result = await listAiVaultSessions(args, { signal: controller?.signal })
      return projectStructuredAiVaultSessions(result, OPENS_EVERY_STRUCTURED_CHAT)
    } catch (error) {
      // Expected cancellation is a result so Electron does not log rejected IPC as an error.
      if (!isAiVaultScanCancelledError(error)) {
        throw error
      }
      return cancelledAiVaultListResult()
    } finally {
      listCancellations.finish(event, requestToken, controller)
    }
  })
  ipc.handle(
    'aiVault:resolveSessionTitles',
    (_event, args: AiVaultSessionTitlesArgs): Promise<AiVaultSessionTitlesResult> =>
      resolveAiVaultSessionTitles(args)
  )
  ipc.handle(
    'aiVault:cancelListSessions',
    (event, args: { requestToken?: string } | undefined): void => {
      if (typeof args?.requestToken === 'string' && args.requestToken.length <= 128) {
        listCancellations.cancel(event, args.requestToken)
      }
    }
  )
  registerAiVaultResumeHandler(options, ipc, invalidateAiVaultHostLegCache)
  ipc.handle(
    'aiVault:listSubagentSessions',
    (_event, args?: AiVaultSubagentListArgs): Promise<AiVaultSubagentListResult> =>
      listAiVaultSubagentSessions(args)
  )
  ipc.handle('aiVault:desktopForkPoints', async (_event, workspaceId: string, ids: string[]) => {
    if (
      typeof workspaceId !== 'string' ||
      !Array.isArray(ids) ||
      ids.length < 1 ||
      ids.length > 100 ||
      !ids.every((id) => typeof id === 'string') ||
      new Set(ids).size !== ids.length
    ) {
      return []
    }
    const { getStructuredAgentSessionHost } =
      await import('../../native-chat/agent-session-wire/host/structured-agent-session-registry')
    const host = getStructuredAgentSessionHost()
    if (!host) {
      return []
    }
    const { journalSqlReads } =
      await import('../../native-chat/agent-session-journal/journal-sql-reads')
    const records = new Map(host.deps.store.listConversations().map((r) => [r.sessionId, r]))
    const points = []
    for (const id of ids) {
      const record = records.get(id)
      if (
        !record ||
        record.provider !== 'claude' ||
        record.location.workspaceId !== workspaceId ||
        !isNativeLocalLocation(record.location)
      ) {
        return []
      }
      const reads = journalSqlReads(host.deps.journalDatabase.readers, id)
      const { cursor, items } = await reads.continuationContext({
        beforeFence: Number.MAX_SAFE_INTEGER,
        excludeSubmission: '',
        maxReplyBytes: 512 * 1024,
        excludeStatus: true,
        maxScanRows: 256
      })
      const last = items.findLast(
        (item) =>
          !item.agentId &&
          item.body.kind === 'message' &&
          (item.body.role === 'assistant' || item.body.role === 'user')
      )
      const ready =
        last?.body.kind === 'message' &&
        last.body.role === 'assistant' &&
        record.rewind?.phase !== 'prepared' &&
        record.rewind?.phase !== 'provider-succeeded' &&
        !(
          record.conversationCommand?.command === 'clear' &&
          (record.conversationCommand.phase === 'prepared' ||
            record.conversationCommand.state === 'unknown')
        ) &&
        !(await reads.runningTurn({ root: true })) &&
        !(await reads.pendingSubmissions()).length
      points.push({
        sessionId: id,
        title: record.conversationName,
        throughItemId: ready ? last.itemId : null,
        version: JSON.stringify([cursor.epoch, cursor.sequence])
      })
    }
    return points
  })
  ipc.handle('aiVault:desktopParents', async (_event, workspaceId: string, ids: string[]) => {
    if (
      typeof workspaceId !== 'string' ||
      !Array.isArray(ids) ||
      ids.length > 2048 ||
      !ids.every((id) => typeof id === 'string')
    ) {
      return []
    }
    const { getStructuredAgentSessionHost } =
      await import('../../native-chat/agent-session-wire/host/structured-agent-session-registry')
    const host = getStructuredAgentSessionHost()
    if (!host) {
      return []
    }
    const selected = new Set(ids)
    const tabs: [string, string][] = []
    for (const record of host.deps.store.listConversations()) {
      if (
        record.provider !== 'claude' ||
        !selected.has(record.sessionId) ||
        record.location.workspaceId !== workspaceId ||
        !isNativeLocalLocation(record.location)
      ) {
        continue
      }
      const cli = agentSessionProviderHandleChainHead(record.providerHandleChain)?.handle.nativeId
      if (cli) {
        tabs.push([cli, record.sessionId])
      }
    }
    if (tabs.length < 2) {
      return []
    }
    return resolveDesktopParents(await desktopLinks(), tabs)
  })
  ipc.handle('aiVault:getFirstUserPrompt', (_event, args?: AiVaultFirstUserPromptArgs) =>
    handleAiVaultGetFirstUserPrompt(args)
  )
  registerAiVaultDeleteHandler(aiVaultDeleteDeps, ipc, options)
  registerAiVaultScanProgressBroadcast(
    ipc,
    options.broadcastScanProgress ?? (() => {}),
    options.broadcastScanPartialSessions
  )
}

function resetAiVaultCacheForTests(): void {
  resetAiVaultHostLegCacheForTests()
  scanCoordinator = createAiVaultListScanCoordinator()
  handlerOptions = {}
  // Keep tests isolated from the shared local-leg cache.
  resetAiVaultSessionListCacheForTests()
}

export const _internals = {
  listAiVaultSessions,
  resolveAiVaultSessionTitles,
  listAiVaultSubagentSessions,
  deleteAiVaultSession: (args?: AiVaultDeleteSessionArgs) =>
    deleteAiVaultSession(args, aiVaultDeleteDeps),
  resetAiVaultCacheForTests
}

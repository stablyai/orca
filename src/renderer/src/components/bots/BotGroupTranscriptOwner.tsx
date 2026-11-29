import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode
} from 'react'
import { useAppStore } from '@/store'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { resolveWorkspaceDirectory } from '@/lib/workspace/paths/workspace-directory'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { runtimeEnvironmentSupportsCapability } from '@/runtime/rpc/compatibility/runtime-capability-proof'
import { AGENT_SESSION_STATUS_FEED_RUNTIME_CAPABILITY } from '../../../../shared/agent-session/view/agent-session-attention-capabilities'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import { NativeChatTranscriptScope } from '../native-chat/native-chat-transcript-scope'
import { createNativeChatFileLinkExistence } from '../native-chat/links/actions/native-chat-file-link-existence'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import type { NativeChatFileLinkContext } from '../native-chat/links/actions/native-chat-file-link-context'
import { botTarget, type BotOnHost } from '@/lib/bot-hosts'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'

type GroupFileContext = {
  fileLinkContext: NativeChatFileLinkContext
  runtimeContext: RuntimeFileOperationArgs
  existence: ReturnType<typeof createNativeChatFileLinkExistence>
}
type FileOwner = { id: string; folderWorkspaceId: string }
type GroupMemberSessionRef = {
  botId: string
  sessionId: string
  persistedWorkspaceId?: string
  persistedLaunchDirectory?: string
}

const NO_MEMBER_SESSIONS: readonly GroupMemberSessionRef[] = []
const NOOP_UNSUBSCRIBE = () => {}
function parseStringRows(serialized: string): (string | null)[][] {
  if (!serialized) {
    return []
  }
  const parsed: unknown = JSON.parse(serialized)
  if (!Array.isArray(parsed)) {
    return []
  }
  return parsed.flatMap((row) =>
    Array.isArray(row) && row.every((cell) => typeof cell === 'string' || cell === null)
      ? [row]
      : []
  )
}

export function selectBotGroupTurnFileContext<T>(
  fileContexts: ReadonlyMap<string, T | null>,
  sessionId: string | null | undefined,
  botId: string | null | undefined
): T | null {
  if (sessionId && fileContexts.has(sessionId)) {
    return fileContexts.get(sessionId) ?? null
  }
  return (botId ? fileContexts.get(botId) : undefined) ?? null
}

const groupFileContextPools = new WeakMap<object, Map<string, GroupFileContext>>()

export function reconcileGroupFileContexts(input: {
  poolKey: object
  bots: readonly FileOwner[]
  room: (FileOwner & BotOnHost) | undefined
  folders: readonly FolderWorkspace[]
  tabId: string
  target: RuntimeFileOperationArgs['target'] | null
  hostId: ExecutionHostId | undefined
  memberSessions: readonly GroupMemberSessionRef[]
  sessionDirectoryKey: string
  externalWorkspacePathsKey: string
  allowUnconfirmedHomeFallback?: boolean
}): Map<string, GroupFileContext | null> {
  let cache = groupFileContextPools.get(input.poolKey)
  if (!cache) {
    cache = new Map<string, GroupFileContext>()
    groupFileContextPools.set(input.poolKey, cache)
  }
  const result = new Map<string, GroupFileContext | null>()
  const hostFolders = new Map(
    input.folders
      .filter((folder) => !folder.connectionId && getRepoExecutionHostId(folder) === input.hostId)
      .map((folder) => [folder.id, folder])
  )
  const home = input.room && hostFolders.get(input.room.folderWorkspaceId)
  if (!home || !input.target || !input.room) {
    cache.clear()
    return result
  }
  const resolvedWorkspacePaths = new Map<string, string>()
  for (const [id, dir] of parseStringRows(input.externalWorkspacePathsKey)) {
    if (id && dir) {
      resolvedWorkspacePaths.set(id, dir)
    }
  }
  const sessionSummaries = new Map<string, { workspaceId?: string; launchDirectory?: string }>()
  for (const [sessionId, workspaceId, launchDirectory] of parseStringRows(
    input.sessionDirectoryKey
  )) {
    if (sessionId) {
      sessionSummaries.set(sessionId, {
        ...(workspaceId ? { workspaceId } : {}),
        ...(launchDirectory ? { launchDirectory } : {})
      })
    }
  }
  const target = input.target
  const upsertContext = (
    key: string,
    worktreeId: string,
    workspaceRootPath: string,
    cwdPath: string = workspaceRootPath
  ): void => {
    const sameAsHome =
      normalizeRuntimePathForComparison(cwdPath) ===
      normalizeRuntimePathForComparison(home.folderPath)
    const fileLinkContext: NativeChatFileLinkContext = {
      worktreeId: folderWorkspaceKey(home.id),
      worktreePath: home.folderPath,
      runtimeEnvironmentId: runtimeTargetEnvironmentId(target),
      sourceTabId: input.tabId,
      ...(sameAsHome ? {} : { pathBase: cwdPath })
    }
    let context = cache.get(key)
    if (
      !context ||
      context.runtimeContext.target !== target ||
      context.runtimeContext.worktreeId !== worktreeId ||
      context.runtimeContext.worktreePath !== workspaceRootPath ||
      context.fileLinkContext.worktreeId !== fileLinkContext.worktreeId ||
      context.fileLinkContext.worktreePath !== fileLinkContext.worktreePath ||
      context.fileLinkContext.pathBase !== fileLinkContext.pathBase ||
      context.fileLinkContext.sourceTabId !== input.tabId
    ) {
      context = {
        fileLinkContext,
        runtimeContext: {
          target,
          worktreeId,
          worktreePath: workspaceRootPath,
          ...(input.hostId === LOCAL_EXECUTION_HOST_ID
            ? { expectedExecutionHostId: input.hostId }
            : {})
        },
        existence: createNativeChatFileLinkExistence({
          cwd: cwdPath,
          worktreeId,
          worktreePath: workspaceRootPath,
          runtimeEnvironmentId: runtimeTargetEnvironmentId(target),
          connectionId: null
        })
      }
      cache.set(key, context)
    }
    result.set(key, context)
  }

  const botById = new Map(input.bots.map((bot) => [bot.id, bot]))
  upsertContext(input.room.id, folderWorkspaceKey(home.id), home.folderPath)
  for (const owner of input.bots) {
    const folder = hostFolders.get(owner.folderWorkspaceId)
    if (folder) {
      upsertContext(owner.id, folderWorkspaceKey(folder.id), folder.folderPath)
    }
  }
  for (const {
    botId,
    sessionId,
    persistedWorkspaceId,
    persistedLaunchDirectory
  } of input.memberSessions) {
    const owner = botById.get(botId)
    const fallbackFolder = owner ? hostFolders.get(owner.folderWorkspaceId) : undefined
    const summary = sessionSummaries.get(sessionId)
    const rawWorkspaceId = summary?.workspaceId ?? persistedWorkspaceId
    if (!rawWorkspaceId && !input.allowUnconfirmedHomeFallback) {
      result.set(sessionId, null)
      continue
    }
    const parsedSummaryScope = rawWorkspaceId ? parseWorkspaceKey(rawWorkspaceId) : null
    const summaryWorktreeId =
      parsedSummaryScope?.type === 'worktree' ? parsedSummaryScope.worktreeId : rawWorkspaceId
    const worktreeId =
      summaryWorktreeId ?? (fallbackFolder ? folderWorkspaceKey(fallbackFolder.id) : null)
    const isFallbackFolder =
      worktreeId !== null &&
      fallbackFolder !== undefined &&
      worktreeId === folderWorkspaceKey(fallbackFolder.id)
    const workspaceRootPath =
      (summaryWorktreeId ? resolvedWorkspacePaths.get(summaryWorktreeId) : undefined) ??
      (rawWorkspaceId ? resolvedWorkspacePaths.get(rawWorkspaceId) : undefined) ??
      (isFallbackFolder ? fallbackFolder.folderPath : undefined)
    const cwdPath = summary?.launchDirectory ?? persistedLaunchDirectory ?? workspaceRootPath
    if (worktreeId && workspaceRootPath && cwdPath) {
      upsertContext(sessionId, worktreeId, workspaceRootPath, cwdPath)
    } else {
      result.set(sessionId, null)
    }
  }
  for (const id of cache.keys()) {
    if (!result.get(id)) {
      cache.delete(id)
    }
  }
  return result
}

/** Keyed by session id and owner id: each member session's execution directory (falling back to the
 *  bot's home folder), and the room's own home for owner messages. Paths resolve in the writer's
 *  execution directory; every open lands in the room's home, beside the chat. */
export function useBotGroupFileContexts(
  bots: readonly FileOwner[],
  room: (FileOwner & BotOnHost) | undefined,
  tabId: string,
  memberSessions: readonly GroupMemberSessionRef[] = NO_MEMBER_SESSIONS
) {
  const folders = useAppStore(selectFolderWorkspaces)
  const target = room ? botTarget(room) : null
  const hostId = room?.hostId
  const feed = useMemo(
    () =>
      target && memberSessions.length > 0 ? getStructuredAgentSessionStatusFeed(target) : null,
    [target, memberSessions.length]
  )
  const [legacyEnvironmentId, setLegacyEnvironmentId] = useState<string | null>(null)
  const remoteEnvironmentId = target?.kind === 'environment' ? target.environmentId : null
  useEffect(() => {
    if (!remoteEnvironmentId || memberSessions.length === 0) {
      return
    }
    let cancelled = false
    void runtimeEnvironmentSupportsCapability(
      remoteEnvironmentId,
      AGENT_SESSION_STATUS_FEED_RUNTIME_CAPABILITY
    )
      .then((supported) => {
        if (!cancelled) {
          setLegacyEnvironmentId(supported ? null : remoteEnvironmentId)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [remoteEnvironmentId, memberSessions.length])
  const allowUnconfirmedHomeFallback =
    remoteEnvironmentId !== null && legacyEnvironmentId === remoteEnvironmentId
  useEffect(() => (feed ? feed.activate() : undefined), [feed])
  const subscribeSessions = useCallback(
    (listener: () => void) => {
      if (!feed || memberSessions.length === 0) {
        return NOOP_UNSUBSCRIBE
      }
      const unsubscribes = memberSessions.map(({ sessionId }) =>
        feed.subscribeSession(sessionId, listener)
      )
      return () => unsubscribes.forEach((unsubscribe) => unsubscribe())
    },
    [feed, memberSessions]
  )
  const sessionDirectoryKey = useSyncExternalStore(
    subscribeSessions,
    () =>
      feed
        ? JSON.stringify(
            memberSessions.map(({ sessionId }) => {
              const summary = feed.getSnapshot().get(sessionId)
              return [sessionId, summary?.workspaceId ?? null, summary?.launchDirectory ?? null]
            })
          )
        : '',
    () => ''
  )
  const externalWorkspacePathsKey = useAppStore((state) => {
    if (!hostId) {
      return ''
    }
    const workspaceIds = new Set<string>()
    for (const [, workspaceId] of parseStringRows(sessionDirectoryKey)) {
      if (workspaceId) {
        workspaceIds.add(workspaceId)
      }
    }
    for (const { persistedWorkspaceId } of memberSessions) {
      if (persistedWorkspaceId) {
        workspaceIds.add(persistedWorkspaceId)
      }
    }
    if (workspaceIds.size === 0) {
      return ''
    }
    return JSON.stringify(
      [...workspaceIds].sort().map((id) => {
        const scope = parseWorkspaceKey(id)
        const lookupId = scope?.type === 'worktree' ? scope.worktreeId : id
        return [id, resolveWorkspaceDirectory(state, lookupId, hostId) ?? null]
      })
    )
  })
  const poolKey = useMemo(() => ({}), [])
  return useMemo(
    () =>
      reconcileGroupFileContexts({
        poolKey,
        bots,
        room,
        folders,
        tabId,
        target,
        hostId,
        memberSessions,
        sessionDirectoryKey,
        externalWorkspacePathsKey,
        allowUnconfirmedHomeFallback
      }),
    [
      poolKey,
      bots,
      room,
      folders,
      tabId,
      target,
      hostId,
      memberSessions,
      sessionDirectoryKey,
      externalWorkspacePathsKey,
      allowUnconfirmedHomeFallback
    ]
  )
}

export function BotGroupTranscriptOwner({
  context,
  sessionId,
  tabId,
  isVisible,
  children
}: {
  context: GroupFileContext | null
  sessionId: string | null
  tabId: string
  isVisible: boolean
  children: ReactNode
}) {
  const visualOwner = useMemo(
    () =>
      context && sessionId
        ? {
            target: context.runtimeContext.target,
            sessionId,
            tabId,
            worktreeId: context.fileLinkContext.worktreeId
          }
        : null,
    [context, sessionId, tabId]
  )
  const image = useMemo(
    () => ({
      fileLinkContext: context?.fileLinkContext ?? null,
      runtimeContext: context?.runtimeContext ?? null,
      sessionId,
      isVisible
    }),
    [context, sessionId, isVisible]
  )
  return (
    <NativeChatTranscriptScope
      value={{ visualOwner, image, existence: context?.existence ?? null }}
    >
      {children}
    </NativeChatTranscriptScope>
  )
}

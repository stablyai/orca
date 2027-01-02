import { useContext, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import * as z from 'zod'
import {
  normalizeRuntimePathForComparison,
  relativePathInsideRoot
} from '#shared/file-access/cross-platform-path'
import { setsEqual } from '#shared/collections/sets-equal'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import { parseRoutableExecutionHostId } from '#shared/execution-host/execution-host'
import {
  githubReferenceRepo,
  type GitHubRepoReference
} from '#shared/github/markdown/github-reference-links'
import {
  githubRepoIdentityKey,
  repoUpstreamIdentityKey
} from '#shared/github/repositories/repository-identity-key'
import {
  createNativeChatFileLinkChecker,
  type NativeChatFileLinkSnapshot
} from '#shared/native-chat/file-access/native-chat-file-link-existence'
import type { FileLinkExists } from '#shared/native-chat/file-access/native-chat-file-link-tree'
import { nativeChatRootName } from '#shared/native-chat/file-access/native-chat-root-name'
import {
  createPathExistenceBatch,
  requirePathExistenceResults
} from '#shared/file-access/path-existence-batch'
import {
  resolveTerminalFileLink,
  type ParsedTerminalFileLink
} from '#shared/terminal/links/terminal-links'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import {
  useRecheckNativeChatFileLinksWhenSettled,
  type MobileFileLinkExistence,
  type MobileMarkdownLinks
} from '../../../components/markdown/links/mobile-markdown-links-context'
import { BotItemNumberOpenContext, BotPanelOpenContext } from '../../../bots/items/bot-item-open'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { UnvalidatedRpcRequestPort } from '../../../transport/rpc/unvalidated-rpc-request-port'
import { isMobileMethodUnavailableError } from '../../../transport/rpc/mobile-method-unavailable'
import { isFilePathCodeSpan } from '../../../components/markdown/links/markdown-file-path-detection'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../../transport/rpc/rpc-operation-result-reader'
import type { ConnectionState } from '../../../transport/connection/connection-state'
import { fetchGithubRepoSlug } from '../../../source-control/review/github-operations/github-pr-rpc'
import { githubPrRepoSlugSchema } from '../../../source-control/review/github-operations/github-pr-read-reply-schema'
import { nativeChatRepoListRead } from '../../agent-launch/mobile-runtime-repo-operations'
import { EMPTY_WORKSPACE_ROOTS } from './known-workspace-roots'

type MobileNativeChatFileLinkExistence = MobileFileLinkExistence & {
  /** Updates cached workspace root keys in place without discarding files.pathsExist answers. */
  setKnownWorkspaceRoots: (roots: ReadonlySet<string>) => void
  isUnverifiedFallback: FileLinkExists
}

const chatPathsExistRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'files.chat-paths-exist',
    method: 'files.pathsExist',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('chat-paths-exist', z.array(z.unknown()))
  })
)

/** `files.pathsExist` on one host: paths asked together share a request per workspace. A host from
 *  before this check refuses it; `checks()` then turns false and its paths read as the old detector
 *  read them. */
export function createMobileWorkspacePathsExist(client: UnvalidatedRpcRequestPort): {
  ask: (worktreeId: string, relativePath: string) => Promise<boolean>
  checks: () => boolean
} {
  let checks = true
  const pathsExist = createPathExistenceBatch<string>({
    groupKey: (worktree) => worktree,
    run: async (worktree, relativePaths) => {
      const reply = await chatPathsExistRead.request(client, { worktree, relativePaths })
      if (!reply.ok && isMobileMethodUnavailableError(reply.error.code, reply.error.message)) {
        checks = false
        return relativePaths.map((path) => ({ exists: isFilePathCodeSpan(path) }))
      }
      return requirePathExistenceResults(chatPathsExistRead.interpret(reply), relativePaths.length)
    }
  })
  return {
    ask: (worktreeId, relativePath) => pathsExist(`id:${worktreeId}`, relativePath),
    checks: () => checks
  }
}

/** Paths in a chat's text, checked in batches against the chat's workspace on its host. Relative
 *  paths resolve from `pathBase` (the sub-folder an adopted chat runs in) when given. */
export function createMobileNativeChatFileLinkExistence(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  worktreePath: string,
  pathBase: string | null = null,
  worktreeHostId: string | null = null,
  initialKnownWorkspaceRoots: ReadonlySet<string> = EMPTY_WORKSPACE_ROOTS
): MobileNativeChatFileLinkExistence {
  const hostPaths = createMobileWorkspacePathsExist(client)
  let knownWorkspaceRoots = initialKnownWorkspaceRoots
  let rootsVersion = 0
  const rootListeners = new Set<() => void>()
  const expectedHostId = worktreeHostId ?? 'local'
  const hostForbidsTilde = expectedHostId.startsWith('ssh:') || isWslUncPath(worktreePath)
  const rootName = nativeChatRootName(pathBase ?? worktreePath)
  const classify = (
    link: ParsedTerminalFileLink
  ):
    | { kind: 'linked' }
    | { kind: 'fallback' }
    | { kind: 'plain' }
    | { kind: 'ask'; key: string; target: string } => {
    if (hostForbidsTilde && /^~[\\/]/.test(link.pathText)) {
      return { kind: 'plain' }
    }
    const resolved = resolveTerminalFileLink(link, pathBase ?? worktreePath, null)
    const relativePath = resolved
      ? relativePathInsideRoot(worktreePath, resolved.absolutePath)
      : null
    if (relativePath === '') {
      return { kind: 'linked' }
    }
    if (
      resolved &&
      link.line === null &&
      link.column === null &&
      knownWorkspaceRoots.has(normalizeRuntimePathForComparison(resolved.absolutePath))
    ) {
      return { kind: 'linked' }
    }
    if (/[\\/]$/.test(link.pathText)) {
      return { kind: 'plain' }
    }
    // Why: the host checks only its workspace; outside paths link as the old detector linked them.
    if (relativePath === null || !hostPaths.checks()) {
      return isFilePathCodeSpan(link.pathText) ? { kind: 'fallback' } : { kind: 'plain' }
    }
    return { kind: 'ask', key: relativePath, target: relativePath }
  }
  const checker = createNativeChatFileLinkChecker<string>({
    lookup: (link) => {
      const result = classify(link)
      return result.kind === 'fallback' ? { kind: 'linked' } : result
    },
    ask: (relativePath) => hostPaths.ask(worktreeId, relativePath)
  })
  return {
    watch: () => {
      const inner = checker.watch()
      let seenVersion = rootsVersion
      let innerSnapshot = inner.getSnapshot()
      let wrappedSnapshot: NativeChatFileLinkSnapshot = innerSnapshot
      const getSnapshot = (): NativeChatFileLinkSnapshot => {
        const nextInner = inner.getSnapshot()
        if (nextInner !== innerSnapshot || seenVersion !== rootsVersion) {
          innerSnapshot = nextInner
          seenVersion = rootsVersion
          // Fresh closures force memoized markdown trees to re-link when cached roots change.
          wrappedSnapshot = {
            check: (link) => nextInner.check(link),
            peek: (link) => nextInner.peek(link)
          }
        }
        return wrappedSnapshot
      }
      return {
        subscribe: (listener) => {
          rootListeners.add(listener)
          const unsubscribeInner = inner.subscribe(listener)
          return () => {
            rootListeners.delete(listener)
            unsubscribeInner()
          }
        },
        getSnapshot
      }
    },
    recheck: checker.recheck,
    isUnverifiedFallback: (link) => classify(link).kind === 'fallback',
    // Why: an older host links code spans unchecked, so a stripped guess would go unverified.
    get rootName() {
      return hostPaths.checks() ? rootName : undefined
    },
    setKnownWorkspaceRoots: (next) => {
      if (setsEqual(knownWorkspaceRoots, next)) {
        return
      }
      knownWorkspaceRoots = next
      rootsVersion += 1
      for (const listener of rootListeners) {
        listener()
      }
    }
  }
}

// Only the fields the `#123` rule reads; a malformed remote leaves refs as text.
const repoLinkFieldsSchema = z.looseObject({
  id: z.string(),
  upstream: z
    .looseObject({ owner: z.string(), repo: z.string(), host: z.string().optional() })
    .nullish(),
  issueSourcePreference: z.enum(['upstream', 'origin', 'auto']).optional()
})

const chatIssueSourceRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'github.chat-issue-source',
    method: 'github.repoIssueSource',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('chat-issue-source', githubPrRepoSlugSchema)
  })
)

async function loadGitHubReferenceRepo(
  client: RpcClient,
  worktreeId: string,
  worktreeHostId: string | null
): Promise<GitHubRepoReference | null> {
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  const repoHostId = parseRoutableExecutionHostId(worktreeHostId)?.id
  const reply = await chatIssueSourceRead.request(client, {
    repo: `id:${repoId}`,
    ...(repoHostId ? { repoHostId } : {})
  })
  if (reply.ok || !isMobileMethodUnavailableError(reply.error.code, reply.error.message)) {
    const source = chatIssueSourceRead.interpret(reply)
    return githubReferenceRepo(source ? githubRepoIdentityKey(source) : null)
  }

  // Older hosts use the fork alias from the registered project row.
  const [slug, repos] = await Promise.all([
    fetchGithubRepoSlug(client, worktreeId),
    nativeChatRepoListRead.request(client).then((reply) => nativeChatRepoListRead.interpret(reply))
  ])
  if (!slug.ok || !slug.result || !repos.accepted) {
    return null
  }
  const repo = repoLinkFieldsSchema.safeParse(repos.value.find((row) => row.id === repoId))
  if (!repo.success) {
    return null
  }
  const originKey = githubRepoIdentityKey(slug.result)
  const upstreamKey =
    repo.data.issueSourcePreference === 'origin'
      ? null
      : repoUpstreamIdentityKey(repo.data, originKey)
  return githubReferenceRepo(upstreamKey ?? originKey)
}

/** One per chat: file-path existence and the repo bare `#123` refs point to. */
export function useMobileNativeChatMarkdownLinks({
  enabled,
  client,
  connState,
  worktreeId,
  worktreePath,
  worktreeHostId = null,
  knownWorkspaceRoots = EMPTY_WORKSPACE_ROOTS,
  pathBase,
  isWorking,
  linksBareGitHubReferences
}: {
  /** The chat is on screen; the `#123` repo is looked up only then. */
  enabled: boolean
  client: RpcClient | null
  connState: ConnectionState
  worktreeId: string
  worktreePath: string | null
  worktreeHostId?: string | null
  knownWorkspaceRoots?: ReadonlySet<string>
  /** Where relative paths resolve when the chat runs in a workspace sub-folder. */
  pathBase: string | null
  isWorking: boolean
  linksBareGitHubReferences: boolean
}): MobileMarkdownLinks {
  const connected = connState === 'connected'
  const fileLinks = useMemo(
    () =>
      client && worktreePath
        ? createMobileNativeChatFileLinkExistence(
            client,
            worktreeId,
            worktreePath,
            pathBase,
            worktreeHostId
          )
        : null,
    [client, worktreeId, worktreePath, pathBase, worktreeHostId]
  )
  useLayoutEffect(() => {
    fileLinks?.setKnownWorkspaceRoots(knownWorkspaceRoots)
  }, [fileLinks, knownWorkspaceRoots])
  useRecheckNativeChatFileLinksWhenSettled(fileLinks, isWorking)
  // Why: answers missed while the host was unreachable stay plain until something asks again.
  useRecheckNativeChatFileLinksWhenSettled(fileLinks, !connected)

  const [github, setGithub] = useState<{
    client: RpcClient
    worktreeId: string
    worktreeHostId: string | null
    repo: GitHubRepoReference
  } | null>(null)
  const githubRepo =
    github?.client === client &&
    github.worktreeId === worktreeId &&
    github.worktreeHostId === worktreeHostId
      ? github.repo
      : null
  // Folder workspaces have no repo; their bare `#123` stays text, as on desktop.
  const asksGithub =
    enabled && connected && githubRepo === null && !worktreeId.startsWith('folder:')
  useEffect(() => {
    if (!client || !asksGithub) {
      return
    }
    let active = true
    void loadGitHubReferenceRepo(client, worktreeId, worktreeHostId)
      .catch(() => null)
      .then((repo) => {
        if (active && repo) {
          setGithub({ client, worktreeId, worktreeHostId, repo })
        }
      })
    return () => {
      active = false
    }
  }, [client, asksGithub, worktreeId, worktreeHostId])

  const openItem = useContext(BotItemNumberOpenContext)
  const panel = useContext(BotPanelOpenContext)
  const linkedRepo = githubRepo && !linksBareGitHubReferences ? 'qualified-only' : githubRepo
  return useMemo(
    () => ({
      fileLinks,
      githubRepo: linkedRepo,
      openItem,
      openBotSettings:
        panel &&
        ((topic) => panel.open({ settings: { kind: 'work-choice', topic }, fromChat: true }))
    }),
    [fileLinks, linkedRepo, openItem, panel]
  )
}

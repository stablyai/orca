import { useEffect, useMemo, useState } from 'react'
import * as z from 'zod'
import {
  normalizeRuntimePathForComparison,
  relativePathInsideRoot
} from '../../../../../src/shared/file-access/cross-platform-path'
import { isWslUncPath } from '../../../../../src/shared/file-access/wsl-paths'
import { parseRoutableExecutionHostId } from '../../../../../src/shared/execution-host/execution-host'
import {
  githubReferenceRepo,
  type GitHubRepoReference
} from '../../../../../src/shared/github/markdown/github-reference-links'
import {
  githubRepoIdentityKey,
  repoUpstreamIdentityKey
} from '../../../../../src/shared/github/repositories/repository-identity-key'
import {
  createNativeChatFileLinkChecker,
  type NativeChatFileLinkExistence,
  type NativeChatFileLinkLookup
} from '../../../../../src/shared/native-chat/file-access/native-chat-file-link-existence'
import {
  createPathExistenceBatch,
  requirePathExistenceResults
} from '../../../../../src/shared/file-access/path-existence-batch'
import { resolveTerminalFileLink } from '../../../../../src/shared/terminal/links/terminal-links'
import { getRepoIdFromWorktreeId } from '../../../../../src/shared/worktree/id'
import {
  useRecheckNativeChatFileLinksWhenSettled,
  type MobileMarkdownLinks
} from '../../../components/markdown/links/mobile-markdown-links-context'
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
import { worktreeCatalogRead } from '../../../worktree/catalog/worktree-catalog-operations'

const WORKSPACE_ROOT_CATALOG_LIMIT = 10_000

const workspaceRootFieldsSchema = z.looseObject({
  path: z.string(),
  hostId: z.string().nullish()
})

type MobileChatPathTarget =
  | { kind: 'workspaceFile'; relativePath: string }
  | { kind: 'workspaceRoot'; comparisonKey: string }

const chatPathsExistRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'files.chat-paths-exist',
    method: 'files.pathsExist',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('chat-paths-exist', z.array(z.unknown()))
  })
)

/** Paths in a chat's text, checked in batches against the chat's workspace on its host. Relative
 *  paths resolve from `pathBase` (the sub-folder an adopted chat runs in) when given. */
export function createMobileNativeChatFileLinkExistence(
  client: UnvalidatedRpcRequestPort,
  worktreeId: string,
  worktreePath: string,
  pathBase: string | null = null,
  worktreeHostId: string | null = null
): NativeChatFileLinkExistence {
  // Why: a host from before this check refuses it; its paths link as the old detector linked them.
  let hostChecks = true
  const expectedHostId = worktreeHostId ?? 'local'
  const hostForbidsTilde = expectedHostId.startsWith('ssh:') || isWslUncPath(worktreePath)
  let knownWorkspaceRootsPromise: Promise<ReadonlySet<string>> | null = null
  const loadKnownWorkspaceRoots = (): Promise<ReadonlySet<string>> => {
    if (knownWorkspaceRootsPromise) {
      return knownWorkspaceRootsPromise
    }
    const pending = (async (): Promise<ReadonlySet<string>> => {
      const reply = await worktreeCatalogRead.request(client, {
        limit: WORKSPACE_ROOT_CATALOG_LIMIT
      })
      if (!reply.ok && isMobileMethodUnavailableError(reply.error.code, reply.error.message)) {
        return new Set<string>()
      }
      const catalog = worktreeCatalogRead.interpret(reply)
      if (!catalog.accepted) {
        throw new Error('worktree catalog unavailable')
      }
      const roots = new Set<string>()
      for (const row of catalog.value.worktrees ?? []) {
        const parsed = workspaceRootFieldsSchema.safeParse(row)
        if (!parsed.success || !parsed.data.path.trim()) {
          continue
        }
        if ((parsed.data.hostId ?? 'local') !== expectedHostId) {
          continue
        }
        roots.add(normalizeRuntimePathForComparison(parsed.data.path))
      }
      return roots
    })().catch((error) => {
      if (knownWorkspaceRootsPromise === pending) {
        knownWorkspaceRootsPromise = null
      }
      throw error
    })
    knownWorkspaceRootsPromise = pending
    return pending
  }
  const pathsExist = createPathExistenceBatch<string>({
    groupKey: (worktree) => worktree,
    run: async (worktree, relativePaths) => {
      const reply = await chatPathsExistRead.request(client, { worktree, relativePaths })
      if (!reply.ok && isMobileMethodUnavailableError(reply.error.code, reply.error.message)) {
        hostChecks = false
        return relativePaths.map((path) => ({ exists: isFilePathCodeSpan(path) }))
      }
      return requirePathExistenceResults(chatPathsExistRead.interpret(reply), relativePaths.length)
    }
  })
  const worktree = `id:${worktreeId}`
  const checker = createNativeChatFileLinkChecker<MobileChatPathTarget>({
    lookup: (link) => {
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
      const workspaceRootCandidate = (): NativeChatFileLinkLookup<MobileChatPathTarget> => {
        if (!resolved || link.line !== null || link.column !== null) {
          return { kind: 'plain' }
        }
        const comparisonKey = normalizeRuntimePathForComparison(resolved.absolutePath)
        return {
          kind: 'ask',
          key: `workspaceRoot:${comparisonKey}`,
          target: { kind: 'workspaceRoot', comparisonKey }
        }
      }
      if (/[\\/]$/.test(link.pathText)) {
        return workspaceRootCandidate()
      }
      // Why: the host checks only its workspace; outside paths link as files when they look like one,
      // or as another registered workspace root on the same host.
      if (relativePath === null || !hostChecks) {
        return isFilePathCodeSpan(link.pathText) ? { kind: 'linked' } : workspaceRootCandidate()
      }
      return { kind: 'ask', key: relativePath, target: { kind: 'workspaceFile', relativePath } }
    },
    ask: async (target) =>
      target.kind === 'workspaceRoot'
        ? (await loadKnownWorkspaceRoots()).has(target.comparisonKey)
        : pathsExist(worktree, target.relativePath)
  })
  return {
    watch: checker.watch,
    recheck: () => {
      knownWorkspaceRootsPromise = null
      checker.recheck()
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
  pathBase,
  isWorking
}: {
  /** The chat is on screen; the `#123` repo is looked up only then. */
  enabled: boolean
  client: RpcClient | null
  connState: ConnectionState
  worktreeId: string
  worktreePath: string | null
  worktreeHostId?: string | null
  /** Where relative paths resolve when the chat runs in a workspace sub-folder. */
  pathBase: string | null
  isWorking: boolean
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

  return useMemo(() => ({ fileLinks, githubRepo }), [fileLinks, githubRepo])
}

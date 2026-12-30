import { orchestrationDbClassLoading } from '../../orchestration/db/orchestration-db-class'
import { isFloatingWorkspaceId } from '#shared/workspace/identity/floating-workspace-worktree'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group-member-session'
import { botOfSession } from '../../../bots/chats/bot-session-tabs'
import { createChatOrcaSessionIdResolver } from '../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { chatWorkerDispatches } from '../../orchestration/workers/turn-stops/chat-worker-error-escalation'
import { randomUUID } from 'node:crypto'
import { isRepoOnCatalogHost, LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { getProjectIdentityKey } from '#shared/project/host-setup/project-host-setup-projection'
import { deriveGitRemoteIdentity } from '#shared/git/remotes/git-remote-identity'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import {
  structuredAgentPermissionModes,
  savedChatPermissionMode
} from '#shared/agent-launch/permissions/agent-chat-permission-support'
import {
  readAgentSessionExecutionOptions,
  withChatModel
} from '#shared/agent-session/options/protocol/agent-session-execution-options'
import { listedModelDescribing } from '#shared/agent-session/options/model-catalog/structured-agent-session-listed-model'
import type {
  ChatMoveCheckParams,
  ChatMoveCheckResult,
  ChatMoveCheckReply
} from '#shared/rpc-contract/chat-move/chat-move-check'
import { getRuntimeEnvironmentRegistryRoot } from '../../environments/catalog/runtime-environment-registry-root'
import { loadOrCreateHostInstallationId } from '../../hosts/platform-probe/host-descriptor'
import { getRemoteServerUpdaterSnapshot } from '../../hosts/management/remote-server-updater'
import { structuredAgentChatProgramInstalled } from '../../agent-session/launch/structured-agent-availability'
import { filterSupportedSwitchOptions } from '../../../native-chat/agent-session-wire/operations/structured-agent-session-provider-handoff'
import { resolveLocalProjectRuntimeForRepo } from '../../../workspaces/execution-host/local-project-runtime-resolution'
import { MoveGitError, withMoveGit } from '../../../workspaces/chat-move/move-git'
import { packMoveBundle } from '../../../workspaces/chat-move/move-bundle'
import {
  requireInstalledStructuredHost,
  requireStructuredAgentAudience
} from './structured-sessions/creation/structured-agent-session-gate'
import type { RpcContext } from '../core'

type Host = Awaited<ReturnType<typeof requireInstalledStructuredHost>>
type Request = Extract<ChatMoveCheckParams, { installationId: string }>

export function hasUnreadMoveMail(ctx: RpcContext, sessionId: string) {
  const root = createChatOrcaSessionIdResolver()(sessionId)
  return ctx.runtime.parts.orchestration
    .getOrchestrationDb()
    .inbox.hasUnreadMessages(`orca_session_id:${root}`)
}

export async function sourceRefusal(ctx: RpcContext, host: Host, sessionId: string) {
  const loading = orchestrationDbClassLoading()
  if (loading) {
    await loading
  }
  const record = host.deps.store.requireWritableRecord(sessionId)
  const { location, rewind, conversationCommand } = record
  const db = ctx.runtime.parts.orchestration.getOrchestrationDb()
  const root = createChatOrcaSessionIdResolver()(sessionId)
  if (
    location.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
    location.wslDistro ||
    (location.workspaceKind !== 'git-worktree' && !isFloatingWorkspaceId(location.workspaceId)) ||
    isBotGroupMemberSession(sessionId) ||
    botOfSession(ctx.runtime.parts.bots.records, sessionId, host)
  ) {
    return 'unsupported'
  }
  if (hasUnreadMoveMail(ctx, sessionId)) {
    return 'mail'
  }
  if (chatWorkerDispatches(sessionId, db).length) {
    return 'task'
  }
  if (
    db.dispatches.listDispatchesCreatedByAny({ orcaSessionIds: [root], paneKeys: [] }, 0).length
  ) {
    return 'workers'
  }
  if (rewind?.phase === 'prepared' || rewind?.phase === 'provider-succeeded') {
    return 'rewind'
  }
  if (
    conversationCommand?.phase === 'prepared' ||
    conversationCommand?.state === 'unknown' ||
    conversationCommand?.replacementSessionId
  ) {
    return 'command'
  }
  return null
}

async function hostCheck(
  ctx: RpcContext,
  params: Request,
  signal: AbortSignal
): Promise<ChatMoveCheckReply> {
  const { installationId } = params
  if (
    installationId !== (await loadOrCreateHostInstallationId(getRuntimeEnvironmentRegistryRoot()))
  ) {
    return { reason: 'wrong-host' }
  }
  const { parts } = ctx.runtime
  const { status } = await getRemoteServerUpdaterSnapshot(parts.host.getRuntimeId())
  if (status.state === 'downloaded' && status.installing) {
    return { reason: 'updating' }
  }
  const host = await requireInstalledStructuredHost(
    ctx,
    'sessionId' in params ? params.sessionId : undefined
  )
  signal.throwIfAborted()
  return 'sessionId' in params
    ? checkSource(ctx, host, params, signal)
    : checkTarget(ctx, host, params, signal)
}

export async function moveSourceRepo(
  ctx: RpcContext,
  workspaceId: string,
  signal: AbortSignal,
  checkLargeFiles = false
) {
  const { parts } = ctx.runtime
  const store = parts.host.requireStore()
  let largeFiles = false
  const tree = await parts.catalog.showManagedWorktree(`id:${workspaceId}`, LOCAL_EXECUTION_HOST_ID)
  const repo = store.getRepo(tree.repoId)
  if (!repo || !isRepoOnCatalogHost(repo) || isWslUncPath(tree.path)) {
    return { reason: 'unsupported' } as const
  }
  const remote = await withMoveGit(
    tree.path,
    async (git) => {
      if (checkLargeFiles) {
        await git.records(['ls-files', '-z', '--', ':(top,attr:filter=lfs)'], () => {
          largeFiles = true
          return true
        })
      }
      return deriveGitRemoteIdentity(await git.run(['remote', '-v']))
    },
    signal
  )
  if (!remote) {
    return { reason: 'no-remote' } as const
  }
  const project = getProjectIdentityKey({ id: repo.id, gitRemoteIdentity: remote })
  return { tree, remote, project, largeFiles }
}

async function checkSource(
  ctx: RpcContext,
  host: Host,
  params: Extract<Request, { sessionId: string }>,
  signal: AbortSignal
): Promise<ChatMoveCheckReply> {
  const { installationId } = params
  const { sessionId } = params
  const reason = await sourceRefusal(ctx, host, sessionId)
  if (reason) {
    return { reason }
  }
  const record = host.deps.store.requireWritableRecord(sessionId)
  const { location, provider: agent, permissionMode, conversationName: name } = record
  const work = await host.currentWork(sessionId, { signal })
  const working = Boolean(
    host.hasChildWorkOpen(sessionId) ||
    work?.working() ||
    work?.actionablePromptIds().length ||
    host.startingSessionIds().includes(sessionId)
  )
  let project = null
  let largeFiles = false
  if (!isFloatingWorkspaceId(location.workspaceId)) {
    const match = await moveSourceRepo(ctx, location.workspaceId, signal, true)
    if (match.reason) {
      return match
    }
    const { tree, remote } = match
    project = match.project
    largeFiles = match.largeFiles
    if (params.trial && working) {
      await packMoveBundle(tree.path, null, remote.remoteName, randomUUID(), signal)
    }
  }
  const options = filterSupportedSwitchOptions(
    host.deps.agents,
    agent,
    readAgentSessionExecutionOptions(record.options) ?? undefined
  )
  const cleared = Boolean(
    record.providerContextBoundary || host.deps.store.latestClearedFrom(sessionId)
  )
  return {
    side: 'source',
    installationId,
    project,
    agent,
    options,
    permissionMode,
    name,
    working,
    largeFiles,
    cleared
  }
}

export async function moveTargetRepo(ctx: RpcContext, project: string | null, signal: AbortSignal) {
  const store = ctx.runtime.parts.host.requireStore()
  const matches =
    project === null
      ? []
      : store
          .getRepos()
          .filter(
            (repo) =>
              isRepoOnCatalogHost(repo) &&
              repo.kind !== 'folder' &&
              getProjectIdentityKey(repo) === project
          )
  if (project && matches.length !== 1) {
    return { reason: matches.length ? 'project-ambiguous' : 'project-missing' } as const
  }
  const repo = matches[0]
  if (repo) {
    const runtime = resolveLocalProjectRuntimeForRepo(store, repo)
    if (
      isWslUncPath(repo.path) ||
      (runtime && (runtime.status !== 'resolved' || runtime.runtime.kind === 'wsl'))
    ) {
      return { reason: 'unsupported' } as const
    }
    const remote = await withMoveGit(
      repo.path,
      async (git) => deriveGitRemoteIdentity(await git.run(['remote', '-v'])),
      signal
    )
    if (!remote || getProjectIdentityKey({ id: repo.id, gitRemoteIdentity: remote }) !== project) {
      return { reason: 'project-missing' } as const
    }
  }
  return { repo }
}

async function checkTarget(
  ctx: RpcContext,
  host: Host,
  params: Extract<Request, { agent: string }>,
  signal: AbortSignal
): Promise<ChatMoveCheckReply> {
  const { parts } = ctx.runtime
  const { installationId } = params
  const { agent, project, permissionMode } = params
  requireStructuredAgentAudience(ctx, agent)
  const match = await moveTargetRepo(ctx, project, signal)
  if (match.reason) {
    return match
  }
  const { repo } = match
  const definition = host.deps.agents.definition(agent)
  if (!definition || !(await structuredAgentChatProgramInstalled(agent, parts.host))) {
    return { reason: 'not-installed' }
  }
  signal.throwIfAborted()
  const catalog = await parts.chatHost.structuredAgentModelCatalog()
  const listing = await catalog?.read({
    agent,
    workspacePath: repo?.path,
    waitForListing: true,
    progress: false
  })
  if (listing?.unavailable) {
    return { reason: listing.unavailable.reason === 'notSignedIn' ? 'signed-out' : 'not-installed' }
  }
  let options = filterSupportedSwitchOptions(host.deps.agents, agent, params.options)
  const modelChanged = Boolean(
    options?.model &&
    listing &&
    listing.origin !== 'unknown' &&
    !listedModelDescribing(listing.models, undefined, options.model)
  )
  if (modelChanged) {
    options = withChatModel(options, undefined)
  }
  const modes = structuredAgentPermissionModes(agent, definition.permissionModes)
  const mode = modes && savedChatPermissionMode(modes, permissionMode)
  if (mode) {
    options = { ...options, permissionMode: mode }
  }
  return {
    side: 'target',
    installationId,
    repoId: repo?.id ?? null,
    folder: repo?.path ?? null,
    options,
    automatic: Boolean(mode && mode !== 'own' && mode === permissionMode),
    modelChanged
  }
}

export async function checkChatMove(
  ctx: RpcContext,
  params: ChatMoveCheckParams,
  signal: AbortSignal
): Promise<ChatMoveCheckResult> {
  try {
    signal.throwIfAborted()
    if (!('from' in params)) {
      return await hostCheck(ctx, params, signal)
    }
    const id = params.from ?? params.to
    if (ctx.caller?.kind !== 'desktop' || !id) {
      return { reason: 'unsupported' }
    }
    if (params.from && params.to) {
      return { reason: 'this-computer-first' }
    }
    const local = await loadOrCreateHostInstallationId(getRuntimeEnvironmentRegistryRoot())
    const { remoteCheck, readCheck } = await import('./chat-move-remote')
    const remote = await remoteCheck(id, local, signal)
    if (typeof remote !== 'string') {
      return remote
    }
    const sourceParams = { sessionId: params.sessionId, trial: params.trial }
    const source = params.from
      ? await readCheck(id, { ...sourceParams, installationId: remote }, signal)
      : await hostCheck(ctx, { ...sourceParams, installationId: local }, signal)
    if ('reason' in source) {
      return source
    }
    if (source.side !== 'source') {
      return { reason: 'invalid' }
    }
    const { agent, options, project, permissionMode } = source
    const targetParams = { agent, options, project, permissionMode }
    const target = params.to
      ? await readCheck(id, { ...targetParams, installationId: remote }, signal)
      : await hostCheck(ctx, { ...targetParams, installationId: local }, signal)
    if ('reason' in target) {
      return target
    }
    if (target.side !== 'target') {
      return { reason: 'invalid' }
    }
    return { source, target }
  } catch (error) {
    return { reason: error instanceof MoveGitError ? error.reason : 'invalid' }
  }
}

import { resolveOrchestrationParty } from '../../orchestration/addressing/orchestration-party'
import { roleMailboxesOf } from '../../orchestration/addressing/role-mailbox-reader'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { orchestrationDbClassLoading } from '../../orchestration/db/orchestration-db-class'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { isFloatingWorkspaceId } from '#shared/workspace/identity/floating-workspace-worktree'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group-member-session'
import { botOfSession } from '../../../bots/chats/bot-session-tabs'
import { readDispatchWorkers } from './orchestration/worker/session-workers-method'
import { isWorkerStarting } from './orchestration/worker/start/readiness/worker-start-waits'
import { createChatOrcaSessionIdResolver } from '../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  observeStructuredSession,
  structuredWorkerSession
} from '../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { chatWorkerDispatches } from '../../orchestration/workers/turn-stops/chat-worker-error-escalation'
import { isRepoOnCatalogHost, LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { getProjectIdentityKey } from '#shared/project/host-setup/project-host-setup-projection'
import { join } from 'node:path'
import { deriveGitRemoteIdentities } from '#shared/git/remotes/git-remote-identity'
import type { Repo } from '#shared/repository/repo-types'
import { mapWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { isStructuredAgentSessionCommandTurnId } from '#shared/agent-session/view/structured-agent-session-command-turn-identity'
import { readCachedRemoteVerbose } from '../../../git/remotes/remote-verbose-cache'
import { structuredAgentSessionImmediatePermission } from '../../../native-chat/agent-session-wire/options/structured-agent-session-launch-permission'
import { isWslMoveWorkspaceHostOwned } from '../../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { runtimeVisibleRepos } from '../../workspaces/catalog/runtime-visible-catalog'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import {
  structuredAgentPermissionModes,
  savedChatPermissionMode
} from '#shared/agent-launch/permissions/agent-chat-permission-support'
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
import {
  clearMoveTrials,
  readBranchCommits,
  readHeldCommits,
  tryMoveBundle
} from '../../../workspaces/chat-move/move-bundle'
import { readMoveHead } from '../../../workspaces/chat-move/move-snapshot'
import {
  requireInstalledStructuredHost,
  requireStructuredAgentAudience
} from './structured-sessions/creation/structured-agent-session-gate'
import type { RpcContext } from '../core'

type Host = Awaited<ReturnType<typeof requireInstalledStructuredHost>>
type Request = Extract<ChatMoveCheckParams, { installationId: string }>

export function chatMoveMailCheck(db: OrchestrationDb, root: string) {
  const party = resolveOrchestrationParty(`orca_session_id:${root}`, db)
  return () =>
    [party.address, ...roleMailboxesOf(db, party)].some((box) => db.inbox.hasUnreadMessages(box))
}

/** A bot's chat and a chat without a project move without a checkout. */
export const movesWithoutProject = (workspaceId: string, botMove: string | undefined) =>
  botMove !== undefined || isFloatingWorkspaceId(workspaceId)

export async function sourceRefusal(
  ctx: RpcContext,
  host: Host,
  { sessionId, botMove }: { sessionId: string; botMove?: string }
) {
  await orchestrationDbClassLoading()
  const record = host.deps.store.requireWritableRecord(sessionId)
  const { location, rewind, conversationCommand } = record
  const db = ctx.runtime.parts.orchestration.getOrchestrationDb()
  const root = createChatOrcaSessionIdResolver()(sessionId)
  if (
    location.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
    location.wslDistro ||
    isWslMoveWorkspaceHostOwned(location.workspaceId) ||
    isBotGroupMemberSession(sessionId) ||
    (botOfSession(ctx.runtime.parts.bots.records, sessionId, host) !== null) !==
      (botMove !== undefined)
  ) {
    return 'unsupported'
  }
  if (
    location.workspaceKind !== 'git-worktree' &&
    !movesWithoutProject(location.workspaceId, botMove)
  ) {
    return 'no-remote'
  }
  if (chatMoveMailCheck(db, root)()) {
    return 'mail'
  }
  if (chatWorkerDispatches(sessionId, db).length) {
    return 'task'
  }
  // A bot's move waits for those that run here. What the others report waits in their Run.
  if (
    !botMove &&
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

/** Whether a worker that one of these chats started runs on this computer: it is being brought up, or its agent
 *  is there now, however long it was silent. Any other could hold a bot here for ever. */
export async function hasRunningWorkers(
  { runtime }: Pick<RpcContext, 'runtime'>,
  roots: string[],
  signal: AbortSignal
): Promise<boolean> {
  await orchestrationDbClassLoading()
  const { dispatches } = runtime.parts.orchestration.getOrchestrationDb()
  const open = dispatches.listDispatchesCreatedByAny({ orcaSessionIds: roots, paneKeys: [] }, 0)
  const workers = await readDispatchWorkers(
    runtime,
    open.map(({ id }) => id),
    { signal }
  )
  const { agents } = runtime.parts
  const isThere = async (worker: (typeof workers)[number]) => {
    const { dispatchId, state, host, chatSessionId, address, startedAt } = worker
    if (host !== 'local' || (state !== 'working' && state !== 'unverifiable')) {
      return false
    }
    // Its Setup can run for minutes before there is an agent.
    if (isWorkerStarting(dispatchId)) {
      return true
    }
    if (!address) {
      return false
    }
    if (chatSessionId) {
      // One at rest says 'working' too, until somebody writes to it.
      const running = structuredWorkerSession({ sessionId: chatSessionId })
      return (
        running.kind === 'here' &&
        (observeStructuredSession(running.sessionId).status === 'live' ||
          getStructuredAgentSessionHost()?.reads.agentStarting(running.sessionId) === true)
      )
    }
    const seen = await agents.checkTerminalAgentPresence(address, startedAt).catch(() => null)
    return seen === 'live' || (seen !== 'exited' && agents.isTerminalRunningAgent(address))
  }
  return (await Promise.all(workers.map(isThere))).includes(true)
}

const trialFolder = (host: Host) =>
  join(host.deps.journalDatabase.stateDirectory, 'chat-move-trials')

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
  await clearMoveTrials(trialFolder(host))
  return 'sessionId' in params
    ? checkSource(ctx, host, params, signal)
    : checkTarget(ctx, host, params, signal)
}

export async function moveSourceRepo(ctx: RpcContext, workspaceId: string, signal: AbortSignal) {
  const { parts } = ctx.runtime
  const store = parts.host.requireStore()
  let largeFiles = false
  const tree = await parts.catalog.showManagedWorktree(`id:${workspaceId}`, LOCAL_EXECUTION_HOST_ID)
  const repo = store.getRepo(tree.repoId)
  if (!repo || !isRepoOnCatalogHost(repo) || isWslUncPath(tree.path)) {
    return { reason: 'unsupported' } as const
  }
  let commits: string[] = []
  const projects = await withMoveGit(
    tree.path,
    async (git) => {
      await git.records(['ls-files', '-z', '--', ':(top,attr:filter=lfs)'], () => {
        largeFiles = true
        return true
      })
      const named = remoteProjects(repo, await git.run(['remote', '-v']))
      if (named.length) {
        await readMoveHead(git)
        commits = await readBranchCommits(git)
      }
      return named
    },
    signal
  )
  if (!projects.length) {
    return { reason: 'no-remote' } as const
  }
  return { tree, projects, commits, largeFiles }
}

/** `working`: also while it waits for an answer, which `asks` says. */
export async function chatWork(
  host: Pick<Host, 'currentWork' | 'hasChildWorkOpen' | 'startingSessionIds'>,
  sessionId: string,
  signal: AbortSignal
) {
  const work = await host.currentWork(sessionId, { signal })
  const asks = Boolean(work?.actionablePromptIds().length)
  const working = Boolean(
    asks ||
    host.hasChildWorkOpen(sessionId) ||
    work?.working() ||
    host.startingSessionIds().includes(sessionId)
  )
  return { work, working, asks }
}

async function checkSource(
  ctx: RpcContext,
  host: Host,
  params: Extract<Request, { sessionId: string }>,
  signal: AbortSignal
): Promise<ChatMoveCheckReply> {
  const { installationId, sessionId } = params
  const reason = await sourceRefusal(ctx, host, params)
  if (reason) {
    return { reason }
  }
  const record = host.deps.store.requireWritableRecord(sessionId)
  const { location, provider: agent, conversationName: name } = record
  const { work, working } = await chatWork(host, sessionId, signal)
  if (isStructuredAgentSessionCommandTurnId(work?.activeTurnId() ?? '')) {
    return { reason: 'command' }
  }
  let projects: string[] = []
  let commits: string[] = []
  let largeFiles = false
  if (!movesWithoutProject(location.workspaceId, params.botMove)) {
    const match = await moveSourceRepo(ctx, location.workspaceId, signal)
    if (match.reason) {
      return match
    }
    projects = match.projects
    commits = match.commits
    largeFiles = match.largeFiles
    if (params.trial && working) {
      await tryMoveBundle(match.tree.path, params.trial, trialFolder(host), signal)
    }
  }
  const options = filterSupportedSwitchOptions(host.deps.agents, agent, record.options)
  const cleared = Boolean(
    record.providerContextBoundary || host.deps.store.latestClearedFrom(sessionId)
  )
  return {
    side: 'source',
    installationId,
    projects,
    commits,
    agent,
    options,
    permissionMode: structuredAgentSessionImmediatePermission(host.deps, record) ?? undefined,
    name,
    working,
    largeFiles,
    cleared
  }
}

/** The project a repo's own remote names, then its parent. Any other remote says nothing about it. */
function remoteProjects(repo: Repo, remoteVerbose: string) {
  const remotes = deriveGitRemoteIdentities(remoteVerbose)
  const own = remotes.find((it) => it.remoteName !== 'upstream')
  const parent = remotes.find((it) => it.remoteName === 'upstream')
  return [own, parent].flatMap((gitRemoteIdentity) =>
    gitRemoteIdentity ? [getProjectIdentityKey({ id: repo.id, gitRemoteIdentity })] : []
  )
}

export async function moveTargetRepo(ctx: RpcContext, projects: string[], signal: AbortSignal) {
  const store = ctx.runtime.parts.host.requireStore()
  const repos = runtimeVisibleRepos(store).filter(
    (repo) => isRepoOnCatalogHost(repo) && repo.kind !== 'folder'
  )
  const inWsl = (repo: Repo) => {
    const runtime = resolveLocalProjectRuntimeForRepo(store, repo)
    return (
      isWslUncPath(repo.path) ||
      (runtime && (runtime.status !== 'resolved' || runtime.runtime.kind === 'wsl'))
    )
  }
  const native = projects.length ? repos.filter((repo) => !inWsl(repo)) : []
  const named = await mapWithConcurrency(native, 4, async (repo) =>
    remoteProjects(repo, await readCachedRemoteVerbose(repo.path, { signal }).catch(() => ''))
  )
  const fits = (project: string | undefined, theirs: 0 | 1) => ({
    project,
    matches: native.filter((_, index) => project && named[index][theirs] === project)
  })
  // One's own remote may be the other's parent; a parent both have is no match.
  const [own, parent] = projects
  const found = [fits(own, 0), fits(own, 1), fits(parent, 0)].find((it) => it.matches.length)
  const { project = null, matches = [] } = found ?? {}
  if (projects.length && matches.length !== 1) {
    const wsl = repos.some((it) => inWsl(it) && projects.includes(getProjectIdentityKey(it)))
    const missing = wsl ? 'unsupported' : 'project-missing'
    return { reason: found ? 'project-ambiguous' : missing } as const
  }
  return { repo: matches[0], project }
}

async function checkTarget(
  ctx: RpcContext,
  host: Host,
  params: Extract<Request, { agent: string }>,
  signal: AbortSignal
): Promise<ChatMoveCheckReply> {
  const { parts } = ctx.runtime
  const { installationId } = params
  const { agent, projects, permissionMode, botMove } = params
  requireStructuredAgentAudience(ctx, agent)
  const match = await moveTargetRepo(ctx, projects, signal)
  if (match.reason) {
    return match
  }
  const { repo, project } = match
  const held = repo
    ? await withMoveGit(repo.path, (git) => readHeldCommits(git, params.commits), signal)
    : []
  const definition = host.deps.agents.definition(agent)
  const canInstall = botMove
    ? parts.chatHost
        .getStructuredAgentSessionCreateSupport(`id:${FLOATING_TERMINAL_WORKTREE_ID}`, agent)
        .then(({ supported }) => supported)
    : structuredAgentChatProgramInstalled(agent, parts.host)
  if (!definition || !(await canInstall)) {
    return { reason: 'not-installed' }
  }
  signal.throwIfAborted()
  const catalog = await parts.chatHost.structuredAgentModelCatalog()
  const listing =
    catalog &&
    (await waitForPromiseWithSignal(
      catalog.read({ agent, workspacePath: repo?.path, waitForListing: true, progress: false }),
      signal
    ))
  if (listing?.unavailable && !botMove) {
    return { reason: listing.unavailable.reason === 'notSignedIn' ? 'signed-out' : 'not-installed' }
  }
  let options = filterSupportedSwitchOptions(host.deps.agents, agent, params.options)
  const modes = structuredAgentPermissionModes(agent, definition.permissionModes)
  const mode = modes && savedChatPermissionMode(modes, permissionMode)
  if (mode) {
    options = { ...options, permissionMode: mode }
  }
  return {
    side: 'target',
    installationId,
    project,
    held,
    repoId: repo?.id ?? null,
    folder: repo?.path ?? null,
    options,
    automatic: Boolean(mode && mode !== 'own' && mode === permissionMode),
    modelChanged: false
  }
}

/** Both computers' answers inside the caller's scope, so a move can go on in the same one. */
export async function checkBothHosts(
  ctx: RpcContext,
  params: Extract<ChatMoveCheckParams, { from: string | null }>,
  ids: { local: string; remote: string },
  signal: AbortSignal
): Promise<ChatMoveCheckResult> {
  const id = params.from ?? params.to ?? ''
  const { local, remote } = ids
  const { readCheck } = await import('./chat-move-remote')
  const { sessionId, botMove } = params
  const askSource = (trial?: string[]) =>
    params.from
      ? readCheck(id, { sessionId, botMove, trial, installationId: remote }, signal)
      : hostCheck(ctx, { sessionId, botMove, trial, installationId: local }, signal)
  const source = await askSource()
  if ('reason' in source) {
    return source
  }
  if (source.side !== 'source') {
    return { reason: 'invalid' }
  }
  const { agent, options, projects, commits, permissionMode } = source
  const targetParams = { agent, options, projects, commits, permissionMode, botMove }
  const target = params.to
    ? await readCheck(id, { ...targetParams, installationId: remote }, signal)
    : await hostCheck(ctx, { ...targetParams, installationId: local }, signal)
  if ('reason' in target) {
    return target.reason === 'not-installed' && botMove ? { reason: target.reason, agent } : target
  }
  if (target.side !== 'target') {
    return { reason: 'invalid' }
  }
  if (params.trial && source.working && target.project) {
    const tried = await askSource(target.held)
    if ('reason' in tried) {
      return tried
    }
  }
  return { source, target }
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
    const { withRemoteHost } = await import('./chat-move-remote')
    return await withRemoteHost(id, local, signal, (remote, signal) =>
      checkBothHosts(ctx, params, { local, remote }, signal)
    )
  } catch (error) {
    return { reason: error instanceof MoveGitError ? error.reason : 'invalid' }
  }
}

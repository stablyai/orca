import { stat } from 'node:fs/promises'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { actsForOwner } from '#shared/bots/access/bot-acts-for'
import { lastOrchestrationDbRecovery } from '../../orchestration/db/orchestration-db-file'
import { loadOrchestrationDbClass } from '../../orchestration/db/orchestration-db-class'
import {
  isOrcaSessionId,
  type OrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { canonicalOrcaSessionId } from '../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import {
  isRecordedStructuredWorkerSession,
  readStructuredAgentSessionRecord,
  resolveStructuredWorkerIdentityForSession
} from '../../orchestration/terminal-authority/structured-sessions/structured-worker-authority'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import {
  getRepoExecutionHostId,
  isNativeLocalLocation
} from '#shared/execution-host/execution-host'
import { splitWorktreeId } from '#shared/worktree/id'
import { botOwnerOf } from '../../../bots/workspaces/bot-workspace-place'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { resolveProjectRuntimeContext } from '../../project-context/project-runtime-context-resolver'
import { resolveProjectProxySettings } from '../../../network/project-proxy/project-proxy-resolution'

async function databaseExists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return false
    }
    throw error
  }
}

type ChatAuthority = { read: () => OrchestrationDb | null; path: () => string }

const lastRecoveryByDatabase = new WeakMap<OrchestrationDb, number>()

export async function resolveChatProjectEnv(
  { location, provider, sessionId, createdAt }: AgentSessionRecord,
  store: RuntimeStore,
  readExtraHomeFolderIds: () => readonly string[],
  authority: ChatAuthority
): Promise<Record<string, string>> {
  if (
    // Hermes tools share one profile gateway across unrelated chats.
    provider === 'hermes' ||
    !isNativeLocalLocation(location) ||
    !isOrcaSessionId(sessionId) ||
    location.workspaceKind !== 'git-worktree'
  ) {
    return {}
  }
  const parsed = splitWorktreeId(location.workspaceId)
  if (!parsed?.repoId || !parsed.worktreePath) {
    return {}
  }
  const repoId = parsed.repoId
  const setups = store.getProjectHostSetups()
  const matches = setups.filter(
    (row) => row.repoId === repoId && row.hostId === location.executionHostId
  )
  const setup = matches[0]
  if (matches.length !== 1 || !setup?.projectId || setup.setupState !== 'ready') {
    return {}
  }
  const project = store.getProjects().find((row) => row.id === setup.projectId)
  if (!project) {
    return {}
  }
  // A project may configure only a proxy; its URL lives in the host-local store, not ProjectConfig.
  const projectProxy = await resolveProjectProxySettings(project.id)
  if (
    !projectProxy &&
    !project.config?.secretDeclarations?.length &&
    !Object.keys(project.config?.envVars ?? {}).length
  ) {
    return {}
  }
  const meta = store.peekWorktreeMetaForHost(location.workspaceId, location.executionHostId)
  if (meta?.botOwner && !meta.botOwner.released) {
    return {}
  }
  const repo = store.getRepoForHost(repoId, location.executionHostId)
  if (
    !repo ||
    setup.path !== repo.path ||
    getRepoExecutionHostId(repo) !== location.executionHostId ||
    botOwnerOf(store, location, { readExtraHomeFolderIds })
  ) {
    return {}
  }
  if (!(await mayReceiveProjectEnv(sessionId, createdAt, authority))) {
    return {}
  }
  const context = await resolveProjectRuntimeContext({
    store: {
      getRepo: () => repo,
      getProjects: () => [project],
      getProjectHostSetups: () => setups
    },
    repoId,
    projectId: setup.projectId,
    principal: { kind: 'chat' },
    stage: 'runtime',
    timeoutMs: 3500,
    resolveProjectProxy: async () => projectProxy
  })
  // Ownership may have changed while waiting for a provider.
  if (!(await mayReceiveProjectEnv(sessionId, createdAt, authority))) {
    return {}
  }
  if (context.timedOutRequired) {
    throw new Error('Project secret lookup timed out. Check your secret manager and try again.')
  }
  const missing = [
    ...context.missingRequiredSecrets,
    ...context.failedRequiredSecrets.map((entry) => entry.name)
  ]
  if (missing.length) {
    throw new Error(
      `Required secrets unavailable for Chat (${missing.join(', ')}). Check Project Settings → Secrets & environment.`
    )
  }
  return context.env
}

async function mayReceiveProjectEnv(
  sessionId: OrcaSessionId,
  createdAt: number,
  authority: ChatAuthority
): Promise<boolean> {
  // A worker can launch inside a user's existing worktree without owning it.
  let db = authority.read()
  if (!db && (await databaseExists(authority.path()))) {
    // The file may have appeared since startup while its lazy reader is still loading.
    await loadOrchestrationDbClass()
    db = authority.read()
    if (!db) {
      return false
    }
  }
  if (resolveStructuredWorkerIdentityForSession(sessionId, db)) {
    return false
  }
  const root = canonicalOrcaSessionId(sessionId)
  // A crash can leave the recovery copy without a replacement database.
  let recovery = db ? lastRecoveryByDatabase.get(db) : undefined
  if (recovery === undefined) {
    recovery = await lastOrchestrationDbRecovery(authority.path())
    if (db) {
      lastRecoveryByDatabase.set(db, recovery)
    }
  }
  if (recovery) {
    const started =
      root === sessionId ? createdAt : readStructuredAgentSessionRecord(root)?.createdAt
    if (!started || started <= recovery) {
      return false
    }
  }
  if (db) {
    const stamp = db.botConversationActsFor.getBotConversationActsFor(root)
    if (isRecordedStructuredWorkerSession(root, db) || (stamp && !actsForOwner(stamp.actsFor))) {
      return false
    }
  }
  return true
}

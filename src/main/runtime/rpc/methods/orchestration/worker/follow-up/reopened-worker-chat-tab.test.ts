// Real-store, delivery-enabled proof for reopening a closed chat worker's tab only once the chat
// may have its task, including retries, person reveals, and restart-cut recovery.
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { structuredAgentSessionTabId } from '#shared/agent-session/view/structured-agent-session-projection'
import {
  createOrcaSessionId,
  formatOrcaSessionAddress,
  type OrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '#shared/orca-profiles/constants'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { claudeProviderHandle } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { initOrcaProfilePaths } from '../../../../../../orca-profiles/profile-storage-paths'
import {
  closeTestStores,
  createStore,
  makeRepo
} from '../../../../../../persistence/persistence-test-harness'
import { closeTestJournalHostDatabases } from '../../../../../../native-chat/agent-session-journal/store-lifecycle/journal-host-database-test-support'
import { createStructuredAgentSessionLogger } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { getStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { standInDispatch } from '../../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { stopStructuredAgentSessionRuntime } from '../../../../../agent-session/installation/structured-agent-session-runtime'
import {
  AuthorityRuntime,
  root,
  type AuthorityRig
} from '../../../../../agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import {
  seedTestAgentSessionRecordStore,
  withTestAgentSessionDatabase
} from '../../../../../agent-session/records/agent-session-record-store-persistence.test-fixture'
import { openTestAgentSessionRecordStoreSlot } from '../../../../../agent-session/records/agent-session-record-store-test-harness'
import { withChatTabChanges } from '../../../../../session-tabs/chat/agent-session-tab-layout'
import { chatTabCommandsSettled } from '../../../../../terminal/layout/session-layout-apply.test-fixture'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerIdentities,
  structuredWorkerProcessIncarnation
} from '../../../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { eraseRpcMethods, isStreamingMethod, type RpcContext } from '../../../../core'
import { ORCHESTRATION_METHODS } from '../../orchestration'
import { STRUCTURED_AGENT_SESSION_METHODS } from '../../../structured-sessions/structured-agent-session'
import { SESSION_TAB_CLOSE_METHODS } from '../../../session-tabs/session-tab-close-methods'
import { continueUnreadWorkerMail } from '../../messaging/settled-worker-follow-through'

const ALL_METHODS = eraseRpcMethods([
  ...ORCHESTRATION_METHODS,
  ...STRUCTURED_AGENT_SESSION_METHODS,
  ...SESSION_TAB_CLOSE_METHODS
])

const tempDirs: string[] = []
let generations = 0

afterEach(() => {
  structuredWorkerIdentities.clear()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

/** Opens the real session store and host with delivery left enabled so starts actually run or fail. */
async function openLiveHost(
  rig: Omit<AuthorityRig, 'runtime' | 'store' | 'host' | 'acquire'>,
  runtime = new AuthorityRuntime(rig.profile)
): Promise<AuthorityRig> {
  await openTestAgentSessionRecordStoreSlot({
    stateDirectory: root,
    hostId: 'local',
    legacySessionTabIds: runtime.capturedSelection(),
    teammateHomeBots: () => [],
    logger: createStructuredAgentSessionLogger()
  })
  const store = await runtime.parts.host.openAgentSessionRecordStore()
  await runtime.parts.chatHost.ensureStructuredAgentSessionHost()
  const host = getStructuredAgentSessionHost()!
  return { ...rig, runtime, store, host, acquire: vi.spyOn(host.deps.adapter, 'acquire') }
}

async function callRpc(
  rig: AuthorityRig,
  name: string,
  params: Record<string, unknown>,
  extraCtx: Partial<RpcContext> = {}
): Promise<unknown> {
  const method = ALL_METHODS.find((candidate) => candidate.name === name)
  if (!method || isStreamingMethod(method)) {
    throw new Error(`Method not found: ${name}`)
  }
  const ctx: RpcContext = {
    runtime: rig.runtime,
    clientCapabilities: [STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY],
    ...extraCtx
  }
  return method.handler(method.params ? method.params.parse(params) : undefined, ctx)
}

function tabRowsOf(sessionId: string) {
  return withTestAgentSessionDatabase(root, (db) =>
    db.prepare('SELECT tab_id FROM agent_session_tabs WHERE session_id = ?').all(sessionId)
  )
}

function savedTabsOf(rig: AuthorityRig, worktreeId: string, sessionId: string) {
  const tabs = rig.profile.getWorkspaceSession(LOCAL_EXECUTION_HOST_ID).unifiedTabs?.[worktreeId]
  return (tabs ?? []).filter((tab) => tab.entityId === sessionId)
}

function allowAgent(rig: AuthorityRig) {
  vi.spyOn(rig.runtime.parts.chatHost, 'getStructuredAgentSessionCreateSupport').mockResolvedValue({
    supported: true,
    agent: 'claude'
  } as never)
  vi.spyOn(rig.runtime.parts.workers, 'validateOrchestrationAgentLauncher').mockImplementation(
    () => {}
  )
}

function installWorkingAgent(rig: AuthorityRig) {
  const { adapter } = rig.host.deps
  const dispatched: string[] = []
  adapter.closeSession = vi.fn(async () => true)
  adapter.forceCloseSession = vi.fn(async () => true)
  adapter.disposeSession = vi.fn(async () => true)
  adapter.releaseAcquisition = vi.fn(async () => true)
  adapter.acknowledgeSessionRelease = vi.fn()
  adapter.hasOwnedAcquisition = () => false
  adapter.stoppedAcquisition = () => undefined
  rig.acquire.mockImplementation(async ({ fence, spawnToken, identity }) => ({
    acquisitionGeneration: `generation-${++generations}`,
    launchAccount: { kind: 'untracked' as const },
    process: {
      hostId: 'local',
      pid: process.pid,
      processStartTimeMs: 1_700_000_000_000,
      spawnToken
    },
    link: {
      linkId: `link-live-${fence}`,
      handle: claudeProviderHandle(`provider-${identity.sessionId}`, null),
      origin: 'resumed' as const,
      mintedAtFence: fence,
      observedAt: Date.now()
    }
  }))
  vi.spyOn(adapter, 'open').mockImplementation(async () => ({ reportedOptions: { model: '' } }))
  vi.spyOn(adapter, 'dispatch').mockImplementation(
    standInDispatch((async (input: { body: { blocks: { text?: string }[] } }) => {
      const text = input.body.blocks.map((block) => block.text ?? '').join('')
      dispatched.push(text)
      return {
        state: 'accepted',
        providerIdentity: { provider: 'claude', messageUuid: randomUUID() }
      }
    }) as never) as never
  )
  return dispatched
}

async function seedReleasedChatWorker() {
  const profile = createStore()
  initOrcaProfilePaths()
  const repoPath = join(root, 'repo-1')
  const wtPath = join(root, 'wt-1')
  const botPath = join(root, 'bot-home')
  mkdirSync(repoPath, { recursive: true })
  mkdirSync(botPath, { recursive: true })
  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com'
  }
  execFileSync('git', ['init', '-b', 'main'], { cwd: repoPath, env: gitEnv, stdio: 'ignore' })
  execFileSync('git', ['commit', '--allow-empty', '-m', 'init'], {
    cwd: repoPath,
    env: gitEnv,
    stdio: 'ignore'
  })
  execFileSync('git', ['worktree', 'add', '-b', 'wt-1', wtPath], {
    cwd: repoPath,
    env: gitEnv,
    stdio: 'ignore'
  })

  profile.addRepo(makeRepo({ id: 'repo-1', path: repoPath, kind: 'git' }))
  const group = profile.createProjectGroup({
    name: 'Bots',
    parentPath: botPath,
    connectionId: null,
    parentGroupId: null,
    createdFrom: 'manual'
  })
  const botFolder = profile.createFolderWorkspace({
    projectGroupId: group.id,
    folderPath: botPath,
    name: 'Bot Home'
  })
  const botWorkspaceId = folderWorkspaceKey(botFolder.id)
  const worktreeId = `repo-1::${wtPath}`
  const botSessionId = createOrcaSessionId(randomUUID)
  const workerSessionId = createOrcaSessionId(randomUUID)

  const makeRecord = (
    sessionId: OrcaSessionId,
    workspaceId: string,
    kind: 'git-worktree' | 'folder'
  ) => {
    const base = agentSessionRecordFixture(
      agentSessionLeaseFixture({
        sessionId,
        ownerProcess: null,
        reservedSpawnToken: null,
        claimStatus: 'released',
        deathEvidence: {
          kind: 'exit-observed',
          detail: 'settled',
          observedAt: 1_500,
          ownerFence: 7
        }
      })
    )
    return {
      ...base,
      provider: 'claude' as const,
      providerHandleChain: [
        {
          linkId: `link-${sessionId}`,
          origin: 'created' as const,
          mintedAtFence: base.lease.runtimeFence,
          observedAt: 1_000,
          handle: claudeProviderHandle(`provider-${sessionId}`, null)
        }
      ],
      location: { ...base.location, workspaceId, workspaceKind: kind }
    }
  }

  await seedTestAgentSessionRecordStore(root, {
    records: [
      makeRecord(botSessionId, botWorkspaceId, 'folder'),
      makeRecord(workerSessionId, worktreeId, 'git-worktree')
    ],
    sessionTabs: [botSessionId, workerSessionId].map((sessionId) => ({
      tabId: structuredAgentSessionTabId(sessionId),
      sessionId
    }))
  })

  let session = getDefaultWorkspaceSession()
  session =
    withChatTabChanges(LOCAL_EXECUTION_HOST_ID, session, botWorkspaceId, [
      {
        open: {
          sessionId: botSessionId,
          agent: 'claude',
          tabId: structuredAgentSessionTabId(botSessionId)
        }
      }
    ]) ?? session
  session =
    withChatTabChanges(LOCAL_EXECUTION_HOST_ID, session, worktreeId, [
      {
        open: {
          sessionId: workerSessionId,
          agent: 'claude',
          tabId: structuredAgentSessionTabId(workerSessionId)
        }
      }
    ]) ?? session
  profile.parts.sessionSnapshots.setWorkspaceSession(session)
  await profile.flushPendingOrThrowAsync()

  const rig = await openLiveHost({
    profile,
    workspace: worktreeId,
    groupId: group.id,
    folderId: botFolder.id
  })
  const db = new OrchestrationDb(':memory:')

  const bindCatalog = (targetRig: AuthorityRig, targetDb: OrchestrationDb) => {
    targetRig.runtime.parts.crew.setOrchestrationDb(targetDb)
    targetRig.runtime.parts.registry.refreshPtyWorktreeRecordsFromController = async () => new Set()
    const wt = {
      id: worktreeId,
      repoId: 'repo-1',
      path: wtPath,
      head: 'abc123',
      branch: 'refs/heads/wt-1',
      isBare: false,
      isMainWorktree: false,
      displayName: 'wt-1',
      comment: '',
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: Date.now()
    }
    vi.spyOn(targetRig.runtime.parts.catalog.worktreeCatalog, 'forHost').mockImplementation((id) =>
      id === worktreeId ? (wt as never) : null
    )
    vi.spyOn(targetRig.runtime.parts.catalog.worktreeCatalog, 'fromId').mockImplementation((id) =>
      id === worktreeId ? (wt as never) : null
    )
    vi.spyOn(targetRig.runtime.parts.catalog, 'showManagedTerminalWorkspace').mockResolvedValue(
      wt as never
    )
  }

  bindCatalog(rig, db)
  await rig.runtime.parts.chats.restoreStructuredAgentSessionTabs()
  await chatTabCommandsSettled()

  const runId = db.runs.createRun({
    objective: 'reopen closed worker',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: botSessionId
  }).id
  const task = db.tasks.createTask({ runId, spec: 'initial work' })
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'session', orcaSessionId: botSessionId },
    maxDepth: Number.MAX_SAFE_INTEGER,
    taskId: task.id,
    startOptions: { agent: 'claude', worktree: worktreeId }
  })
  const workerHandle = mintStructuredWorkerHandle()
  const paneKey = mintStructuredWorkerPaneKey(workerSessionId)
  const processIncarnation = structuredWorkerProcessIncarnation(workerSessionId)
  structuredWorkerIdentities.register({
    handle: workerHandle,
    sessionId: workerSessionId,
    agent: 'claude',
    paneKey,
    processIncarnation,
    worktreeId,
    hostScope: { kind: 'local', hostId: 'local' }
  })
  db.workerAuthority.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle: workerHandle,
    paneKey,
    processIncarnation,
    hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
    worktreeId,
    setupState: 'not_applicable',
    effects: [{ kind: 'worktree', id: worktreeId, action: 'reused' }],
    terminalOwnership: 'created'
  })
  db.workerReports.settleWorkerReport({
    taskId: task.id,
    dispatchId: dispatch.id,
    outcome: 'succeeded',
    result: 'done'
  })

  const released = (await callRpc(rig, 'orchestration.workerRelease', {
    dispatch: dispatch.id
  })) as { state: string }
  await chatTabCommandsSettled()
  expect(released.state).toBe('released')
  expect(await tabRowsOf(workerSessionId)).toHaveLength(0)
  allowAgent(rig)

  const latestDispatchId = (targetDb: OrchestrationDb) =>
    (
      targetDb.db
        .prepare('SELECT dispatch_id FROM worker_dispatches ORDER BY rowid DESC LIMIT 1')
        .get() as { dispatch_id: string }
    ).dispatch_id

  const waitSettled = (targetDb: OrchestrationDb, expectedCount: number) =>
    vi.waitFor(
      () => {
        const rows = targetDb.db
          .prepare('SELECT state FROM worker_dispatches ORDER BY rowid')
          .all() as { state: string }[]
        expect(rows.length).toBeGreaterThanOrEqual(expectedCount)
        expect(rows.at(-1)!.state).not.toBe('starting')
      },
      { timeout: 15_000, interval: 50 }
    )

  return {
    rig,
    db,
    repoPath,
    wtPath,
    worktreeId,
    botWorkspaceId,
    botSessionId,
    workerSessionId,
    dispatchId: dispatch.id,
    runId,
    bindCatalog,
    latestDispatchId,
    waitSettled
  }
}

async function watchVisible(
  rig: AuthorityRig,
  sessionId: string,
  run: () => Promise<void>
): Promise<number> {
  let seen = 0
  const timer = setInterval(() => {
    if (rig.host.tabs.isSessionTabVisible(sessionId)) {
      seen++
    }
  }, 15)
  try {
    await run()
    await chatTabCommandsSettled()
  } finally {
    clearInterval(timer)
  }
  return seen
}

async function crashReload(rig: AuthorityRig, unblock: () => void): Promise<AuthorityRig> {
  rig.profile.flushOrThrow()
  const snap = mkdtempSync(join(tmpdir(), 'orca-reopened-snap-'))
  tempDirs.push(snap)
  cpSync(root, snap, { recursive: true })
  unblock()
  await chatTabCommandsSettled()
  await stopStructuredAgentSessionRuntime()
  rig.profile.flushOrThrow()
  await closeTestStores()
  await closeTestJournalHostDatabases()
  for (const name of readdirSync(root)) {
    rmSync(join(root, name), { recursive: true, force: true })
  }
  cpSync(snap, root, { recursive: true })
  const profile = createStore()
  const fresh = await openLiveHost({ ...rig, profile }, new AuthorityRuntime(profile))
  await fresh.runtime.parts.chats.restoreStructuredAgentSessionTabs()
  await chatTabCommandsSettled()
  return fresh
}

describe('reopening a closed chat worker waits for task handover', () => {
  it.each(['folder-gone', 'agent-missing'] as const)(
    'leaves no tab on failed explicit send or unread-mail retries (%s), then delivers task and mail once on recovery',
    async (failure) => {
      const s = await seedReleasedChatWorker()
      if (failure === 'folder-gone') {
        rmSync(s.wtPath, { recursive: true })
      }

      const callerCtx = {
        orchestrationCaller: {
          address: formatOrcaSessionAddress(s.botSessionId),
          terminalHandle: null,
          paneKey: null,
          sessionId: s.botSessionId,
          orcaSessionId: s.botSessionId,
          workspaceId: s.botWorkspaceId
        }
      } as never

      const sendExplicit = async (targetDispatchId: string, body: string) => {
        const receipt = (await callRpc(
          s.rig,
          'orchestration.send',
          {
            from: formatOrcaSessionAddress(s.botSessionId),
            to: `dispatch:${targetDispatchId}`,
            type: 'status',
            subject: 'Explicit follow-up',
            body
          },
          callerCtx
        )) as { state: string }
        expect(receipt.state).toBe('failed')
      }

      const sendUnread = async (targetDispatchId: string, expectedCount: number, body: string) => {
        s.db.messages.insertMessage({
          runId: s.runId,
          from: formatOrcaSessionAddress(s.botSessionId),
          to: `dispatch:${targetDispatchId}`,
          type: 'status',
          subject: 'Unread follow-up',
          body
        })
        continueUnreadWorkerMail(s.rig.runtime, s.db, targetDispatchId)
        await s.waitSettled(s.db, expectedCount)
      }

      // First try on the released worker (explicit for folder-gone, unread mail for agent-missing).
      const firstSeen = await watchVisible(s.rig, s.workerSessionId, () =>
        failure === 'folder-gone'
          ? sendExplicit(s.dispatchId, 'Try again explicitly')
          : sendUnread(s.dispatchId, 2, 'First unread mail')
      )
      expect(firstSeen).toBe(0)
      expect(await tabRowsOf(s.workerSessionId)).toHaveLength(0)
      expect(savedTabsOf(s.rig, s.worktreeId, s.workerSessionId)).toHaveLength(0)

      // Second try on the failed closed retained worker (unread mail for folder-gone, explicit for agent-missing).
      const d2 = s.latestDispatchId(s.db)
      const secondSeen = await watchVisible(s.rig, s.workerSessionId, () =>
        failure === 'folder-gone'
          ? sendUnread(d2, 3, 'Follow-up mail body')
          : sendExplicit(d2, 'Explicit retry')
      )
      expect(secondSeen).toBe(0)
      expect(await tabRowsOf(s.workerSessionId)).toHaveLength(0)

      // Recovery: restore the folder and install a working agent; task and unread mail arrive once each.
      if (failure === 'folder-gone') {
        execFileSync('git', ['worktree', 'prune'], { cwd: s.repoPath })
        execFileSync('git', ['worktree', 'add', s.wtPath, 'wt-1'], {
          cwd: s.repoPath,
          stdio: 'ignore'
        })
      }
      const dispatched = installWorkingAgent(s.rig)
      const d3 = s.latestDispatchId(s.db)
      s.db.messages.insertMessage({
        runId: s.runId,
        from: formatOrcaSessionAddress(s.botSessionId),
        to: `dispatch:${d3}`,
        type: 'status',
        subject: 'Recovery mail',
        body: 'Now work'
      })
      continueUnreadWorkerMail(s.rig.runtime, s.db, d3)
      await s.waitSettled(s.db, 4)
      await vi.waitFor(() =>
        expect(dispatched.some((text) => text.includes('Now work'))).toBe(true)
      )
      await chatTabCommandsSettled()

      expect(await tabRowsOf(s.workerSessionId)).toHaveLength(1)
      expect(dispatched.filter((text) => text.includes('=== TASK ==='))).toHaveLength(1)
      expect(dispatched.filter((text) => text.includes('Now work'))).toHaveLength(1)
    },
    60_000
  )

  it.each(['starting', 'accepted'] as const)(
    'brings the tab back without repeating the task when Orca crashes while %s',
    async (when) => {
      const s = await seedReleasedChatWorker()
      const before = installWorkingAgent(s.rig)
      let unblock!: () => void
      const gate = new Promise<void>((resolve) => {
        unblock = resolve
      })
      if (when === 'starting') {
        s.rig.acquire.mockImplementation(async () => {
          await gate
          throw new Error('process gone')
        })
      } else {
        vi.spyOn(s.rig.runtime.parts.chats, 'publishStructuredAgentSessionTab').mockImplementation(
          () => gate
        )
      }

      try {
        s.db.messages.insertMessage({
          runId: s.runId,
          from: formatOrcaSessionAddress(s.botSessionId),
          to: `dispatch:${s.dispatchId}`,
          type: 'status',
          subject: 'Crash probe',
          body: 'Do this once'
        })
        continueUnreadWorkerMail(s.rig.runtime, s.db, s.dispatchId)
        await vi.waitFor(
          () => {
            const rows = s.db.db
              .prepare('SELECT dispatch_id, stage FROM worker_dispatches ORDER BY rowid')
              .all() as { dispatch_id: string; stage: string }[]
            expect(rows.length).toBe(2)
            expect(rows[1]!.stage).toBe('dispatch_input')
            if (when === 'accepted') {
              expect(before.some((text) => text.includes('=== TASK ==='))).toBe(true)
            }
          },
          { timeout: 10_000, interval: 50 }
        )
        const d2 = s.latestDispatchId(s.db)
        expect(await tabRowsOf(s.workerSessionId)).toHaveLength(0)

        const dbDir = mkdtempSync(join(tmpdir(), 'orca-reopened-db-'))
        tempDirs.push(dbDir)
        const dbFile = join(dbDir, 'orch.db')
        s.db.db.exec(`VACUUM INTO '${dbFile}'`)
        s.rig.runtime.parts.orchestration.orchestrationDatabase.current = null
        s.db.close()

        const freshRig = await crashReload(s.rig, unblock)
        const freshDb = new OrchestrationDb(dbFile)
        s.bindCatalog(freshRig, freshDb)
        allowAgent(freshRig)
        const after = installWorkingAgent(freshRig)

        await freshRig.runtime.parts.workers.reportUnconfirmedWorkerStart(d2)
        await vi.waitFor(async () => expect(await tabRowsOf(s.workerSessionId)).toHaveLength(1), {
          timeout: 10_000,
          interval: 50
        })
        await chatTabCommandsSettled()
        expect(freshDb.workerDispatches.getWorkerDispatch(d2)?.state).toBe(
          when === 'starting' ? 'start_unknown' : 'ready'
        )
        expect(after.filter((text) => text.includes('=== TASK ==='))).toHaveLength(0)
      } finally {
        unblock()
      }
    },
    30_000
  )

  it.each(['fails', 'succeeds'] as const)(
    'keeps the tab a person opens meanwhile when the start %s',
    async (outcome) => {
      const s = await seedReleasedChatWorker()
      const dispatched = installWorkingAgent(s.rig)
      const workingAcquire = s.rig.acquire.getMockImplementation()!
      let releaseAcquire!: () => void
      const gate = new Promise<void>((resolve) => {
        releaseAcquire = resolve
      })
      s.rig.acquire.mockImplementation(async (input) => {
        await gate
        if (outcome === 'fails') {
          throw new Error('provider failed')
        }
        return workingAcquire(input)
      })

      try {
        s.db.messages.insertMessage({
          runId: s.runId,
          from: formatOrcaSessionAddress(s.botSessionId),
          to: `dispatch:${s.dispatchId}`,
          type: 'status',
          subject: 'Reveal race',
          body: 'Meanwhile message'
        })
        continueUnreadWorkerMail(s.rig.runtime, s.db, s.dispatchId)
        await vi.waitFor(() => expect(s.rig.acquire).toHaveBeenCalledTimes(1), {
          timeout: 10_000,
          interval: 50
        })
        expect(await tabRowsOf(s.workerSessionId)).toHaveLength(0)

        await callRpc(s.rig, 'agentSession.reveal', { sessionId: s.workerSessionId })
        await chatTabCommandsSettled()
        expect(await tabRowsOf(s.workerSessionId)).toHaveLength(1)

        releaseAcquire()
        await s.waitSettled(s.db, 2)
        await chatTabCommandsSettled()

        expect(await tabRowsOf(s.workerSessionId)).toHaveLength(1)
        if (outcome === 'succeeds') {
          await vi.waitFor(() =>
            expect(dispatched.some((text) => text.includes('Meanwhile message'))).toBe(true)
          )
          expect(dispatched.filter((text) => text.includes('=== TASK ==='))).toHaveLength(1)
          expect(dispatched.filter((text) => text.includes('Meanwhile message'))).toHaveLength(1)
        }
      } finally {
        releaseAcquire()
      }
    },
    30_000
  )
})

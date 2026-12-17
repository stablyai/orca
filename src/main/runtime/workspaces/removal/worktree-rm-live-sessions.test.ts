import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runProcess } from '@orca/process-host'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { installRealWorkerThreadChildProcesses } from '../../../worker-thread-child-process/worker-thread-child-process-real.test-fixtures'
import { listWorktreesStrict } from '../../../git/worktrees/catalog/worktree-listing'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import type { PtyProcessInfo } from '../../../providers/pty/process-info'
import { setStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import { RpcDispatcher } from '../../rpc/dispatcher'
import { WORKTREE_METHODS } from '../../rpc/methods/workspaces/worktree'
import { FOLDER_WORKSPACE_METHODS } from '../../rpc/methods/workspaces/folder-workspace'
import { loadWorktreeRemovalRecords } from '../../../workspaces/removal/worktree-background-removal'
import {
  closeWorktreeRemovalRecords,
  failedWorktreeRemovals,
  pendingWorktreeRemovals
} from '../../../workspaces/removal/worktree-removal-table'

installRealWorkerThreadChildProcesses()

async function initWorktreeFixture(options: { archiveScript?: string } = {}) {
  const scratch = await realpath(await mkdtemp(join(tmpdir(), 'orca-rm-live-sessions-')))
  const repoPath = join(scratch, 'repo')
  const worktreePath = join(scratch, 'scratch-wt')
  const recordsDir = join(scratch, 'records')
  await mkdir(repoPath, { recursive: true })
  await mkdir(recordsDir, { recursive: true })
  await loadWorktreeRemovalRecords(recordsDir)

  const git = async (args: string[]) => {
    const result = await runProcess({ program: 'git', args, cwd: repoPath })
    expect(result.code, result.stderr).toBe(0)
  }
  await git(['init', '-q', '-b', 'main'])
  await git([
    '-c',
    'user.name=Orca',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '--allow-empty',
    '-qm',
    'seed'
  ])
  await git(['worktree', 'add', '-qb', 'scratch', worktreePath])
  const canonicalPath = (await listWorktreesStrict(repoPath))[1].path
  const repo = {
    id: 'repo-1',
    path: repoPath,
    displayName: 'repo',
    badgeColor: '',
    addedAt: 1,
    ...(options.archiveScript
      ? {
          hookSettings: {
            mode: 'override' as const,
            scripts: { setup: '', archive: options.archiveScript },
            commandSourcePolicy: 'local-only' as const
          }
        }
      : {})
  }
  const worktreeId = `${repo.id}::${canonicalPath}`
  const store = partialRuntimeStore({
    getRepos: () => [repo],
    getRepo: (id) => (id === repo.id ? repo : undefined),
    removeWorktreeMeta: () => {}
  })
  const runtime = new OrcaRuntimeService(store)
  const rpc = new RpcDispatcher({ runtime, methods: [...WORKTREE_METHODS] })
  return { scratch, repoPath, canonicalPath, worktreeId, repo, runtime, rpc }
}

function ptyProcess(id: string, worktreeId: string): PtyProcessInfo {
  return { id, worktreeId, cwd: '', title: '' }
}

function stubLocalProvider(listProcesses: () => Promise<PtyProcessInfo[]>): IPtyProvider {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests exercise only listProcesses and shutdown on the provider.
  return {
    listProcesses,
    shutdown: vi.fn(async () => {})
  } as unknown as IPtyProvider
}

function installStructuredSessionHost(
  records: {
    sessionId: string
    provider: 'claude' | 'codex'
    workspaceId: string
    executionHostId: string
    live: boolean
  }[]
): void {
  const byId = new Map(
    records.map((entry) => [
      entry.sessionId,
      {
        sessionId: entry.sessionId,
        provider: entry.provider,
        location: { workspaceId: entry.workspaceId, executionHostId: entry.executionHostId },
        neverStarted: false,
        ownerObservation: entry.live
          ? { claimStatus: 'live' as const }
          : { claimStatus: 'released' as const, deathEvidence: { reason: 'exited' } }
      }
    ])
  )
  const liveIds = new Set(records.filter((r) => r.live).map((r) => r.sessionId))
  const host = {
    deps: {
      store: {
        listConversations: () => [...byId.values()],
        getConversation: (id: string) => byId.get(id) ?? null
      }
    },
    hasSession: (id: string) => liveIds.has(id),
    reads: { agentStarting: () => false }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal structured host subset read by listStructuredSessionsForWorktree and observeStructuredSession.
  setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
}

const cleanupDirs: string[] = []

afterEach(async () => {
  setStructuredAgentSessionHost(null)
  pendingWorktreeRemovals.clear()
  failedWorktreeRemovals.clear()
  await closeWorktreeRemovalRecords()
  while (cleanupDirs.length > 0) {
    await removeTree(cleanupDirs.pop()!)
  }
})

describe('worktree.rm refuseLiveSessions guard (#71855)', () => {
  it('refuses non-force removal when a live terminal exists, names it, and skips archive hooks and teardown', async () => {
    const markerDir = await realpath(await mkdtemp(join(tmpdir(), 'orca-rm-hook-marker-')))
    cleanupDirs.push(markerDir)
    const markerFile = join(markerDir, 'ran.txt')
    const { scratch, canonicalPath, worktreeId, runtime, rpc } = await initWorktreeFixture({
      archiveScript: `echo ran > "${markerFile}"`
    })
    cleanupDirs.push(scratch)

    const ptyId = `${worktreeId}@@pty-sleep`
    const provider = stubLocalProvider(async () => [ptyProcess(ptyId, worktreeId)])
    vi.spyOn(runtime, 'getLocalProvider').mockReturnValue(provider)
    const stopSpy = vi.spyOn(runtime, 'stopPtysForDestructiveWorktreeRemoval')
    runtime.registerPty(ptyId, worktreeId, null, {
      tabId: 'tab-1',
      leafId: 'leaf-1'
    })
    const listed = await runtime.listTerminals(`id:${worktreeId}`)
    const handle = listed.terminals[0]?.handle
    expect(handle).toMatch(/^term_/)

    const reply = await rpc.dispatch({
      id: 'rm-live',
      authToken: 'test',
      method: 'worktree.rm',
      params: {
        worktree: `path:${canonicalPath}`,
        force: false,
        runHooks: true,
        refuseLiveSessions: true,
        waitForBackgroundRemoval: true
      }
    })

    expect(reply).toMatchObject({
      ok: false,
      error: {
        code: 'worktree_live_sessions',
        message: expect.stringContaining(handle!),
        data: {
          worktreeId,
          terminals: [{ id: handle, handle }],
          agentSessions: []
        }
      }
    })
    expect(existsSync(canonicalPath)).toBe(true)
    expect(existsSync(markerFile)).toBe(false)
    expect(stopSpy).not.toHaveBeenCalled()
  })

  it('refuses unattached provider PTYs and unverifiable liveness, and removes cleanly once no live terminals remain', async () => {
    const { scratch, canonicalPath, worktreeId, runtime, rpc } = await initWorktreeFixture()
    cleanupDirs.push(scratch)

    const orphanPtyId = `${worktreeId}@@pty-orphan`
    let providerProcesses: PtyProcessInfo[] = [ptyProcess(orphanPtyId, worktreeId)]
    let failListing = false
    const provider = stubLocalProvider(async () => {
      if (failListing) {
        throw new Error('daemon unreachable')
      }
      return providerProcesses
    })
    vi.spyOn(runtime, 'getLocalProvider').mockReturnValue(provider)

    // Unattached daemon PTY still blocks removal.
    const orphanReply = await rpc.dispatch({
      id: 'rm-orphan',
      authToken: 'test',
      method: 'worktree.rm',
      params: {
        worktree: `path:${canonicalPath}`,
        force: false,
        refuseLiveSessions: true,
        waitForBackgroundRemoval: true
      }
    })
    expect(orphanReply).toMatchObject({
      ok: false,
      error: {
        code: 'worktree_live_sessions',
        message: expect.stringContaining(orphanPtyId),
        data: { terminals: [{ id: orphanPtyId }] }
      }
    })

    // Unverifiable process listing fails closed without --force.
    providerProcesses = []
    failListing = true
    const unverifiableReply = await rpc.dispatch({
      id: 'rm-unverifiable',
      authToken: 'test',
      method: 'worktree.rm',
      params: {
        worktree: `path:${canonicalPath}`,
        force: false,
        refuseLiveSessions: true,
        waitForBackgroundRemoval: true
      }
    })
    expect(unverifiableReply).toMatchObject({
      ok: false,
      error: {
        code: 'worktree_live_sessions',
        message: expect.stringContaining('daemon unreachable'),
        data: { unverifiable: true, reason: 'daemon unreachable' }
      }
    })

    // Exited local terminals and live terminals on another SSH host do not block removal.
    failListing = false
    runtime.registerPty(`${worktreeId}@@pty-exited`, worktreeId, null, {
      tabId: 'tab-exited',
      leafId: 'leaf-exited',
      terminalHandle: 'term_exited'
    })
    runtime.onPtyExit(`${worktreeId}@@pty-exited`, 0)
    runtime.registerPty(`${worktreeId}@@pty-other-host`, worktreeId, 'ssh-box-1', {
      tabId: 'tab-ssh',
      leafId: 'leaf-ssh',
      terminalHandle: 'term_ssh'
    })

    const cleanReply = await rpc.dispatch({
      id: 'rm-clean',
      authToken: 'test',
      method: 'worktree.rm',
      params: {
        worktree: `path:${canonicalPath}`,
        force: false,
        deleteBranch: false,
        refuseLiveSessions: true,
        waitForBackgroundRemoval: true
      }
    })
    expect(cleanReply).toMatchObject({
      ok: true,
      result: { removed: true, branchDeleted: false, branchDeleteOutcome: 'skipped' }
    })
    expect(existsSync(canonicalPath)).toBe(false)
  })

  it('refuses when a live structured agent session runs in the worktree without leaking its session id', async () => {
    const { scratch, canonicalPath, worktreeId, runtime, rpc } = await initWorktreeFixture()
    cleanupDirs.push(scratch)

    vi.spyOn(runtime, 'getLocalProvider').mockReturnValue(stubLocalProvider(async () => []))
    const secretSessionId = 'secret-session-id-999'
    installStructuredSessionHost([
      {
        sessionId: secretSessionId,
        provider: 'claude',
        workspaceId: worktreeId,
        executionHostId: 'local',
        live: true
      },
      {
        sessionId: 'dormant-session-1',
        provider: 'codex',
        workspaceId: worktreeId,
        executionHostId: 'local',
        live: false
      }
    ])

    const reply = await rpc.dispatch({
      id: 'rm-agent',
      authToken: 'test',
      method: 'worktree.rm',
      params: {
        worktree: `path:${canonicalPath}`,
        force: false,
        refuseLiveSessions: true,
        waitForBackgroundRemoval: true
      }
    })

    expect(reply).toMatchObject({
      ok: false,
      error: {
        code: 'worktree_live_sessions',
        message: expect.stringContaining('1 live agent session (claude)'),
        data: {
          worktreeId,
          terminals: [],
          agentSessions: [{ agent: 'claude' }]
        }
      }
    })
    expect(JSON.stringify(reply)).not.toContain(secretSessionId)
    expect(existsSync(canonicalPath)).toBe(true)
  })

  it('bypasses the live-session refusal when force is true', async () => {
    const { scratch, canonicalPath, worktreeId, runtime, rpc } = await initWorktreeFixture()
    cleanupDirs.push(scratch)

    const ptyId = `${worktreeId}@@pty-forced`
    vi.spyOn(runtime, 'getLocalProvider').mockReturnValue(
      stubLocalProvider(async () => [ptyProcess(ptyId, worktreeId)])
    )
    vi.spyOn(runtime, 'stopPtysForDestructiveWorktreeRemoval').mockResolvedValue(undefined)
    runtime.registerPty(ptyId, worktreeId, null, {
      tabId: 'tab-f',
      leafId: 'leaf-f',
      terminalHandle: 'term_forced'
    })

    const reply = await rpc.dispatch({
      id: 'rm-force',
      authToken: 'test',
      method: 'worktree.rm',
      params: {
        worktree: `path:${canonicalPath}`,
        force: true,
        allowUnverifiedPtyStop: true,
        deleteBranch: false,
        waitForBackgroundRemoval: true
      }
    })

    expect(reply).toMatchObject({
      ok: true,
      result: { removed: true, branchDeleted: false, branchDeleteOutcome: 'skipped' }
    })
    expect(existsSync(canonicalPath)).toBe(false)
  })

  it('excludes only the caller terminal under replyBeforeCallerStop and still refuses other live terminals', async () => {
    const { scratch, canonicalPath, worktreeId, runtime, rpc } = await initWorktreeFixture()
    cleanupDirs.push(scratch)

    const selfPtyId = `${worktreeId}@@pty-self`
    const otherPtyId = `${worktreeId}@@pty-other`
    let processes: PtyProcessInfo[] = [
      ptyProcess(selfPtyId, worktreeId),
      ptyProcess(otherPtyId, worktreeId)
    ]
    vi.spyOn(runtime, 'getLocalProvider').mockReturnValue(stubLocalProvider(async () => processes))
    runtime.registerPty(selfPtyId, worktreeId, null, {
      tabId: 'tab-self',
      leafId: 'leaf-self'
    })
    runtime.registerPty(otherPtyId, worktreeId, null, {
      tabId: 'tab-other',
      leafId: 'leaf-other'
    })
    const listed = await runtime.listTerminals(`id:${worktreeId}`)
    const selfHandle = listed.terminals.find((t) => t.ptyId === selfPtyId)?.handle
    const otherHandle = listed.terminals.find((t) => t.ptyId === otherPtyId)?.handle
    expect(selfHandle).toMatch(/^term_/)
    expect(otherHandle).toMatch(/^term_/)

    const blockedReply = await rpc.dispatch({
      id: 'rm-self-with-other',
      authToken: 'test',
      method: 'worktree.rm',
      params: {
        worktree: `path:${canonicalPath}`,
        force: false,
        refuseLiveSessions: true,
        replyBeforeCallerStop: true,
        callerTerminalHandle: selfHandle,
        waitForBackgroundRemoval: true
      }
    })
    expect(blockedReply).toMatchObject({
      ok: false,
      error: {
        code: 'worktree_live_sessions',
        data: { terminals: [{ id: otherHandle, handle: otherHandle }] }
      }
    })
    expect(existsSync(canonicalPath)).toBe(true)

    // Once the other terminal exits, removing from selfHandle is accepted.
    runtime.onPtyExit(otherPtyId, 0)
    processes = [ptyProcess(selfPtyId, worktreeId)]
    vi.spyOn(runtime, 'stopPtysForDestructiveWorktreeRemoval').mockImplementation(
      async (_id, opts) => {
        await opts?.beforePtyStop?.()
        await opts?.beforeCallerStop?.()
      }
    )

    const selfReply = await rpc.dispatch({
      id: 'rm-self-only',
      authToken: 'test',
      method: 'worktree.rm',
      params: {
        worktree: `path:${canonicalPath}`,
        force: false,
        refuseLiveSessions: true,
        replyBeforeCallerStop: true,
        callerTerminalHandle: selfHandle,
        waitForBackgroundRemoval: true
      }
    })
    expect(selfReply).toMatchObject({
      ok: true,
      result: { removed: false, removing: true, stopsCaller: true }
    })
  })

  it('refuses folderWorkspace.delete with refuseLiveSessions when a live terminal belongs to the folder workspace', async () => {
    const folderId = 'fw-live-1'
    const folderKey = `folder:${folderId}`
    let removed = false
    const store = partialRuntimeStore({
      getRepos: () => [],
      getFolderWorkspaces: () => [
        {
          id: folderId,
          projectGroupId: 'group-1',
          name: 'Scratch',
          folderPath: '/tmp/scratch',
          linkedTask: null,
          comment: '',
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: 0,
          lastActivityAt: 0,
          createdAt: 0,
          updatedAt: 0
        }
      ],
      getProjectGroups: () => [],
      getBots: () => [],
      getWorkspaceSessionHostIds: () => [],
      removeFolderWorkspace: () => {
        removed = true
        return true
      }
    })
    const runtime = new OrcaRuntimeService(store)
    const ptyId = `${folderKey}@@pty-1`
    vi.spyOn(runtime, 'getLocalProvider').mockReturnValue(
      stubLocalProvider(async () => [ptyProcess(ptyId, folderKey)])
    )
    runtime.registerPty(ptyId, folderKey, null, {
      tabId: 'tab-fw',
      leafId: 'leaf-fw'
    })
    const rpc = new RpcDispatcher({ runtime, methods: [...FOLDER_WORKSPACE_METHODS] })

    const reply = await rpc.dispatch({
      id: 'fw-rm-live',
      authToken: 'test',
      method: 'folderWorkspace.delete',
      params: {
        folderWorkspaceId: folderId,
        requireUniqueId: true,
        refuseLiveSessions: true
      }
    })

    expect(reply).toMatchObject({
      ok: false,
      error: {
        code: 'worktree_live_sessions',
        message: expect.stringMatching(/term_/),
        data: {
          terminals: [
            { id: expect.stringMatching(/^term_/), handle: expect.stringMatching(/^term_/) }
          ]
        }
      }
    })
    expect(removed).toBe(false)
  })
})

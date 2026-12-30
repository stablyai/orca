import { WslBridgeOfflineError } from '../../../../../wsl/host-lifecycle/wsl-bridge-offline'
import { hostWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import { handleStructuredAgentSessionCreateSupport } from './structured-agent-session-create-handler'
import { isAgentSessionCreateAdmissionRefusal } from '#shared/agent-session/failures/agent-session-definitive-refusal'
import type { RpcContext } from '../../../core'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../../../../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore
} from '../../../../../persistence/persistence-test-harness'
import {
  recordFreshLaunch,
  reportedLaunchStatement,
  retireLaunch,
  type PtyLaunchFacts
} from '../../../../terminal/launch/launch-evidence'
import { AgentResumeRecords } from '../../../../terminal/stop/agent-resume-records'
import { describe, expect, it, vi } from 'vitest'
import { isAgentSessionRefusalError } from '#shared/agent-session/failures/agent-session-wire-refusals'
import { resolveUncommittedStructuredCreate } from './structured-agent-session-precommit-refusal'
import { prepareStructuredAgentSessionCreateForWorktree } from './structured-agent-session-create'

type PrepareArgs = Parameters<typeof prepareStructuredAgentSessionCreateForWorktree>[0]

const settings = {
  agentCopies: [
    { id: 'claude.source', name: 'Source', agent: 'claude' as const },
    { id: 'claude.other', name: 'Other', agent: 'claude' as const }
  ]
}

/** A fork of a chat that ran as `claude.source`; resolving it copies the source, and returns its copy. */
function forkArgs(
  agentCopy?: string,
  disabled = false,
  replay = false
): PrepareArgs & { copied: string[] } {
  const source = { sessionId: 'source', agentCopy: 'claude.source' }
  const store = {
    getOperationRow: vi.fn(() => null),
    getRecord: (id: string) =>
      id === 'source' || replay ? { ...source, sessionId: id } : undefined
  }
  const host = { deps: { store, agents: {} } }
  const copied: string[] = []
  const resolve = vi.fn(async () => {
    copied.push(source.sessionId)
    return {
      location: { workspaceId: 'ws-1' },
      provider: 'claude',
      agent: 'claude',
      agentCopy: 'claude.source'
    }
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub supplies only what a fork's prepare reads.
  return {
    runtime: {
      parts: {
        host: {
          requireStore: () => ({
            getSettings: () =>
              disabled
                ? { agentCopies: settings.agentCopies.map((copy) => ({ ...copy, disabled: true })) }
                : settings
          })
        },
        chatHost: {
          resolveStructuredAgentSessionCreateIntent: resolve
        }
      }
    },
    ensureHost: vi.fn(async () => host),
    envelope: { sessionId: 'new', clientOperationId: 'op-1', payloadFingerprint: 'fp' },
    worktree: 'id:wt-1',
    agent: 'claude',
    caller: { callerKey: 'desktop' },
    forkFrom: { sessionId: 'source', throughItemId: 'item-1' },
    atRest: true,
    ...(agentCopy ? { agentCopy } : {}),
    copied
  } as unknown as PrepareArgs & { copied: string[] }
}

describe('prepareStructuredAgentSessionCreateForWorktree fork copy', () => {
  it("runs a fork as its source's copy", async () => {
    const plain = await prepareStructuredAgentSessionCreateForWorktree(forkArgs())
    const named = await prepareStructuredAgentSessionCreateForWorktree(forkArgs('claude.source'))
    expect(plain.attachParams.agentCopy).toBe('claude.source')
    expect(named.attachParams.agentCopy).toBe('claude.source')
  })

  it("refuses a fork that names a copy other than its source's before the source is copied", async () => {
    const args = forkArgs('claude.other')
    const caught = await prepareStructuredAgentSessionCreateForWorktree(args).catch(
      (error: unknown) => error
    )
    expect(isAgentSessionRefusalError(caught)).toBe(true)
    expect(args.copied).toEqual([])
  })
})

it.each(['new', 'fork'])(
  'refuses a %s chat before copying or creating anything when the copy is off',
  async (kind) => {
    const args = forkArgs(kind === 'fork' ? undefined : 'claude.source', true)
    if (kind === 'new') {
      delete args.forkFrom
    }
    const result = await resolveUncommittedStructuredCreate(() =>
      prepareStructuredAgentSessionCreateForWorktree(args)
    )
    expect(result).toMatchObject({
      refusal: { message: 'This agent copy is turned off.', createAttemptRefusedBeforeCommit: true }
    })
    expect(args.copied).toEqual([])
  }
)

it.each(['replay', 'resume'])('keeps the turned-off copy on chat %s', async (kind) => {
  const args = forkArgs('claude.source', true, kind === 'replay')
  delete args.forkFrom
  if (kind === 'resume') {
    args.resumeFrom = { providerSessionId: 'existing' }
  }
  const prepared = await prepareStructuredAgentSessionCreateForWorktree(args)
  expect(prepared.attachParams.agentCopy).toBe('claude.source')
})

function resumeArgs(store: Store, hostId = () => 'local') {
  const args = forkArgs()
  delete args.forkFrom
  args.resumeFrom = { providerSessionId: 'existing' }
  args.runtime.parts.host.requireStore = () => store
  Object.assign(args.runtime.parts.chatHost, {
    structuredSessionLocations: {
      resolve: async (worktree: string) => ({
        workspaceId: worktree.slice(3),
        executionHostId: hostId()
      })
    },
    resolveStructuredAgentSessionCreateIntent: async () => ({
      location: { workspaceId: 'wt-1' },
      provider: args.agent,
      agent: args.agent
    })
  })
  return args
}

it('adopts the recorded terminal copy without a client hint after the pane and host are gone', async () => {
  const root = mkdtempSync(join(tmpdir(), 'copy-adoption-'))
  const dataFile = join(root, 'orca-data.json')
  try {
    const store = createSqliteTestStore(Store, { dataFile })
    store.updateSettings(settings)
    const paneKey = 'tab:22222222-2222-4222-8222-222222222222'
    const records = new AgentResumeRecords({
      getStore: () => store,
      getTerminalWorktreeIdForPaneKey: () => 'wt-1',
      getWorkspaceSessionHostIdForWorktree: () => 'local',
      getWorkspaceSessionHostIdsForTab: () => ['local'],
      getPtyRecordForPaneKey: () => null,
      getLaunchStatementForPaneKey: () => ({
        agentCopy: 'claude.source',
        agentArgs: '',
        agentEnv: {}
      })
    })
    records.recordStatus({
      paneKey,
      agentType: 'claude',
      state: 'working',
      prompt: '',
      connectionId: null,
      receivedAt: 1,
      stateStartedAt: 1,
      providerSession: { key: 'session_id', id: 'existing' }
    })
    records.retireExited(paneKey, 2)
    await records.inOrder(async () => {})
    await store.flushPendingOrThrowAsync()
    await closeTestStores()
    const reopened = createSqliteTestStore(Store, { dataFile })
    let executionHostId = 'local'
    const args = resumeArgs(reopened, () => executionHostId)
    const resume = async () =>
      (await prepareStructuredAgentSessionCreateForWorktree(args)).attachParams
    expect((await resume()).agentCopy).toBe('claude.source')
    executionHostId = 'ssh:other'
    expect((await resume()).agentCopy).toBeUndefined()
    executionHostId = 'local'
    args.worktree = 'id:wt-2'
    expect((await resume()).agentCopy).toBeUndefined()
    args.worktree = 'id:wt-1'
    args.resumeFrom = { providerSessionId: 'unrelated' }
    expect((await resume()).agentCopy).toBeUndefined()
  } finally {
    await closeTestStores()
    rmSync(root, { recursive: true, force: true })
  }
})

it('moves saved conversations with the local workspace but not its SSH twin', async () => {
  const root = mkdtempSync(join(tmpdir(), 'copy-move-'))
  const dataFile = join(root, 'orca-data.json')
  try {
    const store = createSqliteTestStore(Store, { dataFile })
    const old = hostWorktreeTarget({ id: 'wt-1', hostId: 'local' })
    const moved = hostWorktreeTarget({ id: 'wt-2', hostId: 'local' })
    const copies = store.parts.terminalConversationCopies
    copies.remember(old, 'claude', 'existing', 'claude.source')
    copies.remember(moved, 'claude', 'another', 'claude.other')
    await store.flushPendingOrThrowAsync()
    store.parts.metadata.migrateWorktreeIdentity(
      hostWorktreeTarget({ id: 'wt-1', hostId: 'ssh:other' }),
      'wt-remote'
    )
    expect(copies.get(old, 'claude', 'existing')).toBe('claude.source')
    store.parts.metadata.migrateWorktreeIdentity(old, moved.id, true)
    await store.flushPendingOrThrowAsync()
    await closeTestStores()
    const saved = createSqliteTestStore(Store, { dataFile }).parts.terminalConversationCopies
    expect(saved.get(moved, 'claude', 'existing')).toBe('claude.source')
    expect(saved.get(moved, 'claude', 'another')).toBe('claude.other')
    expect(saved.get(old, 'claude', 'existing')).toBeUndefined()
  } finally {
    await closeTestStores()
    rmSync(root, { recursive: true, force: true })
  }
})

it('drops the conversation copy only when a plain shell takes over after quit', async () => {
  const root = mkdtempSync(join(tmpdir(), 'copy-shell-'))
  try {
    const store = createSqliteTestStore(Store, { dataFile: join(root, 'orca-data.json') })
    store.updateSettings(settings)
    const copyPane = 'tab:22222222-2222-4222-8222-222222222222'
    const plainPane = 'other:33333333-3333-4333-8333-333333333333'
    const shell: PtyLaunchFacts = { incarnationId: null }
    const plain: PtyLaunchFacts = { incarnationId: null }
    recordFreshLaunch(shell, {
      agent: 'claude',
      token: 'launch',
      config: { agentCopy: 'claude.source', agentArgs: '', agentEnv: {} }
    })
    recordFreshLaunch(plain)
    const pty = (key: string) => (key === copyPane ? shell : plain)
    const records = new AgentResumeRecords({
      getStore: () => store,
      getTerminalWorktreeIdForPaneKey: () => 'wt-1',
      getWorkspaceSessionHostIdForWorktree: () => 'local',
      getWorkspaceSessionHostIdsForTab: () => ['local'],
      getPtyRecordForPaneKey: pty,
      getLaunchStatementForPaneKey: (key, row) => reportedLaunchStatement(pty(key), row, undefined)
    })
    const report = (paneKey: string, id: string) =>
      records.recordStatus({
        paneKey,
        agentType: 'claude',
        state: 'working',
        prompt: '',
        connectionId: null,
        receivedAt: 1,
        stateStartedAt: 1,
        providerSession: { key: 'session_id', id }
      })
    const args = resumeArgs(store)
    const resume = async (providerSessionId: string) =>
      (
        await prepareStructuredAgentSessionCreateForWorktree({
          ...args,
          resumeFrom: { providerSessionId }
        })
      ).attachParams.agentCopy
    report(copyPane, 'first')
    report(copyPane, 'second')
    retireLaunch(shell)
    report(copyPane, 'first')
    expect(await resume('first')).toBe('claude.source')
    report(plainPane, 'first')
    expect(await resume('first')).toBeUndefined()
    store.updateSettings({ agentCopies: [] })
    report(copyPane, 'second')
    await expect(resume('second')).rejects.toMatchObject({
      refusal: { details: { reason: 'agentCopyMissing' } }
    })
    report(plainPane, 'second')
    expect(await resume('second')).toBeUndefined()
    await records.inOrder(async () => {})
  } finally {
    await closeTestStores()
    rmSync(root, { recursive: true, force: true })
  }
})

it('uses a shared OpenCode conversation only with the copy of the requested version', async () => {
  const root = mkdtempSync(join(tmpdir(), 'copy-opencode-'))
  try {
    const store = createSqliteTestStore(Store, { dataFile: join(root, 'orca-data.json') })
    store.updateSettings({
      agentCopies: [{ id: 'opencode.work', name: 'Work', agent: 'opencode' }]
    })
    store.parts.terminalConversationCopies.remember(
      hostWorktreeTarget({ id: 'wt-1', hostId: 'local' }),
      'opencode',
      'existing',
      'opencode.work'
    )
    const args = resumeArgs(store)
    args.agent = 'opencode'
    const resume = async () =>
      (await prepareStructuredAgentSessionCreateForWorktree(args)).attachParams
    expect((await resume()).agentCopy).toBe('opencode.work')
    args.agent = 'opencode2'
    expect((await resume()).agentCopy).toBeUndefined()
    args.agentCopy = 'opencode.work'
    await expect(resume()).rejects.toMatchObject({
      refusal: { details: { reason: 'requestMalformed' } }
    })
  } finally {
    await closeTestStores()
    rmSync(root, { recursive: true, force: true })
  }
})

it('reports an offline WSL bridge during the terminal copy lookup before resume', async () => {
  const root = mkdtempSync(join(tmpdir(), 'copy-wsl-'))
  try {
    const store = createSqliteTestStore(Store, { dataFile: join(root, 'orca-data.json') })
    store.updateSettings(settings)
    store.parts.terminalConversationCopies.remember(
      hostWorktreeTarget({ id: 'wt-1', hostId: 'local' }),
      'claude',
      'existing',
      'claude.source'
    )
    const { worktree, agent, resumeFrom, runtime } = resumeArgs(store, () => {
      throw new WslBridgeOfflineError('Ubuntu', true)
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host lookup refuses before the rest of the runtime is used.
    const ctx = { runtime } as RpcContext
    await expect(
      handleStructuredAgentSessionCreateSupport({ worktree, agent, resumeFrom }, ctx)
    ).rejects.toMatchObject({
      refusal: {
        code: 'agent_session_operation_invalid',
        details: {
          reason: 'launchPreparationFailed',
          wslOffline: { distro: 'Ubuntu', place: 'drive' }
        },
        message:
          'Windows-drive projects opened through this WSL distro are offline. Open them at their Windows drive path, or remove them from Orca.'
      }
    })
  } finally {
    await closeTestStores()
    rmSync(root, { recursive: true, force: true })
  }
})

it('refuses a deleted copy before closing its terminal and again at chat create', async () => {
  const args = forkArgs('claude.deleted')
  delete args.forkFrom
  args.resumeFrom = { providerSessionId: 'existing' }
  const { worktree, agent, agentCopy, resumeFrom, runtime } = args
  const expected = {
    code: 'agent_session_identity_required',
    details: { reason: 'agentCopyMissing' },
    message: 'The agent copy for this conversation no longer exists on this computer.'
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an in-process caller needs only the host store before refusal.
  const ctx = { runtime } as RpcContext
  await expect(
    handleStructuredAgentSessionCreateSupport({ worktree, agent, agentCopy, resumeFrom }, ctx)
  ).rejects.toMatchObject({ refusal: expected })
  const result = await resolveUncommittedStructuredCreate(() =>
    prepareStructuredAgentSessionCreateForWorktree(args)
  )
  if (!('refusal' in result)) {
    throw new Error('Deleted copy admitted')
  }
  expect(result.refusal).toMatchObject({ ...expected, createAttemptRefusedBeforeCommit: true })
  expect(isAgentSessionCreateAdmissionRefusal(result.refusal)).toBe(true)
})

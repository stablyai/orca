import type { PtyLivenessVerdict } from '../../shared/terminal/pty/lifecycle/pty-liveness-verdict'
import { expect, it, vi } from 'vitest'
import {
  pinAgentSessionRecordLaunchDirectory,
  rebaseAgentSessionRecordBotHome
} from '../runtime/agent-session/records/agent-session-record-launch-directory'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { botHomeMoveQuiescence } from './bot-home-move-quiescence'
import { personWorkspaceKey } from '../../shared/workspace/identity/person-workspace-key'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { Bot } from '../../shared/bot-types'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'

const { records, updateRecord, ptys, verdicts } = vi.hoisted(() => ({
  records: new Array<AgentSessionRecord>(),
  updateRecord: vi.fn(),
  ptys: new Map<string, { worktreeId: string; incarnationId?: string }>(),
  verdicts: new Map<string, PtyLivenessVerdict>()
}))
vi.mock('../native-chat/agent-session-wire/host/structured-agent-session-registry', () => ({
  getStructuredAgentSessionHost: () => ({
    deps: {
      store: {
        waitForPendingMutations: async () => {},
        listHeldSessionIds: () => [],
        isSessionUnreadable: () => false,
        listRecords: () => records,
        updateRecord
      }
    }
  })
}))

it('refuses a completed-turn chat whose runtime still owns its lease and identifies it', async () => {
  const release = vi.fn<() => void>()
  const home = homeRecord()
  home.lease = agentSessionLeaseFixture({ sessionId: home.sessionId })
  home.conversationName = 'Home'
  records.splice(0, records.length, home)
  const guard = botHomeMoveQuiescence({
    acquire: async () => release,
    ensureHost: async () => {},
    ptys: () => new Map(),
    getPtyLivenessVerdict: () => null,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The refusal exits before reading the runtime store.
    store: () => ({}) as RuntimeStore
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: This refusal reads only folderWorkspaceId and optional shares.
  await expect(guard({ folderWorkspaceId: 'workspace' } as Bot)).rejects.toThrow('Home (home)')
  expect(release).toHaveBeenCalledOnce()
  records.splice(0)
})

function homeRecord(path = '/bots/before'): AgentSessionRecord {
  const record = agentSessionRecordFixture(
    agentSessionLeaseFixture({ sessionId: 'home', claimStatus: 'released', ownerProcess: null })
  )
  return {
    ...record,
    location: {
      ...record.location,
      workspaceId: folderWorkspaceKey('workspace'),
      workspaceKind: 'folder'
    },
    launchDirectory: path
  }
}
function moveGuard() {
  return botHomeMoveQuiescence({
    acquire: async () => vi.fn<() => void>(),
    ensureHost: async () => {},
    ptys: () => ptys,
    getPtyLivenessVerdict: (id: string) => verdicts.get(id) ?? null,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Optional open-file accessors suffice for this guard.
    store: () => ({}) as RuntimeStore
  })
}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The guard reads only the workspace and optional shares.
const homeBot = { folderWorkspaceId: 'workspace' } as Bot
it('admits a native Home root pin and durably rebases only when the move commits', async () => {
  records.splice(0, records.length, homeRecord())
  updateRecord.mockReset()
  updateRecord.mockImplementation(async (_id, command) => {
    records[0] = rebaseAgentSessionRecordBotHome(records[0], command)
  })
  const guard = moveGuard()
  const lease = await guard(homeBot, ['/bots/before', '/bots/after'])
  expect(updateRecord).not.toHaveBeenCalled()
  await lease.rebaseLaunchDirectories('/bots/after')
  expect(records[0].launchDirectory).toBe('/bots/after')
  await lease.rebaseLaunchDirectories('/bots/after')
  lease.release()
  const reverse = await guard(homeBot, ['/bots/after', '/bots/before'])
  await reverse.rebaseLaunchDirectories('/bots/before')
  expect(records[0].launchDirectory).toBe('/bots/before')
  reverse.release()
  records.splice(0)
})
it.each(['/elsewhere', '/bots/before/subfolder'])(
  'refuses an explicit pin at %s without mutation',
  async (path) => {
    records.splice(0, records.length, homeRecord(path))
    updateRecord.mockReset()
    await expect(moveGuard()(homeBot, ['/bots/before', '/bots/after'])).rejects.toThrow(
      'adopted chat'
    )
    expect(updateRecord).not.toHaveBeenCalled()
    records.splice(0)
  }
)
it('preserves the root pin when another quiescence gate refuses', async () => {
  records.splice(0, records.length, homeRecord())
  updateRecord.mockReset()
  ptys.set('terminal', { worktreeId: folderWorkspaceKey('workspace') })
  await expect(moveGuard()(homeBot, ['/bots/before', '/bots/after'])).rejects.toThrow('terminals')
  expect(records[0].launchDirectory).toBe('/bots/before')
  expect(updateRecord).not.toHaveBeenCalled()
  ptys.clear()
  records.splice(0)
})
it('revalidates ownership and the expected path at the durable write', () => {
  const record = homeRecord()
  record.lease.ownerProcess = agentSessionLeaseFixture().ownerProcess
  expect(() =>
    rebaseAgentSessionRecordBotHome(record, {
      workspaceId: record.location.workspaceId,
      from: ['/bots/before'],
      to: '/bots/after',
      now: 1
    })
  ).toThrow('recovery')
  expect(() =>
    rebaseAgentSessionRecordBotHome(homeRecord('/elsewhere'), {
      workspaceId: record.location.workspaceId,
      from: ['/bots/before'],
      to: '/bots/after',
      now: 1
    })
  ).toThrow('recovery')
})
it('admits the destination pin only during journal recovery and rejects a foreign target', async () => {
  records.splice(0, records.length, homeRecord('/bots/after'))
  await expect(moveGuard()(homeBot, ['/bots/before', '/bots/after'])).rejects.toThrow(
    'adopted chat'
  )
  const lease = await moveGuard()(homeBot, ['/bots/before', '/bots/after'], true)
  await expect(lease.rebaseLaunchDirectories('/elsewhere')).rejects.toThrow('Invalid bot home')
  lease.release()
  records.splice(0)
})
it('refuses an adopted root pin without changing it', async () => {
  const record = homeRecord()
  record.providerHandleChain[0] = { ...record.providerHandleChain[0], origin: 'adopted' }
  records.splice(0, records.length, record)
  updateRecord.mockReset()
  await expect(moveGuard()(homeBot, ['/bots/before', '/bots/after'])).rejects.toThrow(
    'adopted chat'
  )
  expect(updateRecord).not.toHaveBeenCalled()
  expect(records[0]).toEqual(record)
  records.splice(0)
})

it('allows a retained CLI-closed terminal only after exit proof for its current incarnation', async () => {
  records.splice(0)
  ptys.set('terminal', { worktreeId: folderWorkspaceKey('workspace'), incarnationId: 'first' })
  const guard = moveGuard()
  try {
    // A missing verdict, live process, or lost host contact never proves exit.
    const observations: (PtyLivenessVerdict | null)[] = [
      null,
      { status: 'live', ptyIds: ['terminal'] },
      { status: 'unverifiable', reason: 'host unavailable' }
    ]
    for (const verdict of observations) {
      verdicts.clear()
      if (verdict) {
        verdicts.set('terminal', verdict)
      }
      await expect(guard(homeBot)).rejects.toThrow('terminals')
    }
    verdicts.set('terminal', { status: 'exited', incarnationId: 'first' })
    const lease = await guard(homeBot)
    lease.release()
    // Reusing the PTY id cannot reuse the previous process's exit receipt.
    ptys.set('terminal', { worktreeId: folderWorkspaceKey('workspace'), incarnationId: 'second' })
    await expect(guard(homeBot)).rejects.toThrow('terminals')
    verdicts.set('terminal', { status: 'exited' })
    await expect(guard(homeBot)).rejects.toThrow('terminals')
    verdicts.set('terminal', { status: 'exited', incarnationId: 'second' })
    const reusedLease = await guard(homeBot)
    reusedLease.release()
  } finally {
    ptys.clear()
    verdicts.clear()
  }
})

it('checks retained teammate terminals against their physical bot home', async () => {
  records.splice(0)
  const guard = moveGuard()
  ptys.set('teammate-terminal', {
    worktreeId: personWorkspaceKey({
      folderWorkspaceId: 'workspace',
      botId: 'bot',
      accountId: 'former-teammate'
    }),
    incarnationId: 'current'
  })
  try {
    verdicts.set('teammate-terminal', { status: 'live', ptyIds: ['teammate-terminal'] })
    await expect(guard(homeBot)).rejects.toThrow('terminals')
    verdicts.set('teammate-terminal', { status: 'exited', incarnationId: 'previous' })
    await expect(guard(homeBot)).rejects.toThrow('terminals')
    verdicts.set('teammate-terminal', { status: 'exited', incarnationId: 'current' })
    const lease = await guard(homeBot)
    lease.release()
    ptys.set('teammate-terminal', {
      worktreeId: personWorkspaceKey({
        folderWorkspaceId: 'another-home',
        botId: 'another-bot',
        accountId: 'teammate'
      }),
      incarnationId: 'another-current'
    })
    verdicts.clear()
    const unrelatedLease = await guard(homeBot)
    unrelatedLease.release()
  } finally {
    ptys.clear()
    verdicts.clear()
  }
})

it('pins a previously unpinned home chat before a delayed copy can pin the old home', async () => {
  const record = homeRecord()
  delete record.launchDirectory
  records.splice(0, records.length, record)
  updateRecord.mockReset()
  updateRecord.mockImplementation(async (_id, command) => {
    records[0] = rebaseAgentSessionRecordBotHome(records[0], command)
  })
  const lease = await moveGuard()(homeBot, ['/bots/before', '/bots/after'])
  try {
    await lease.rebaseLaunchDirectories('/bots/after')
    expect(records[0].launchDirectory).toBe('/bots/after')
    expect(
      pinAgentSessionRecordLaunchDirectory(records[0], '/bots/before', 2).launchDirectory
    ).toBe('/bots/after')
  } finally {
    lease.release()
    records.splice(0)
  }
})

it('refuses bot home files held under a parent workspace key in any partition', async () => {
  records.splice(0)
  const guard = botHomeMoveQuiescence({
    acquire: async () => vi.fn<() => void>(),
    ensureHost: async () => {},
    ptys: () => new Map(),
    getPtyLivenessVerdict: () => null,
    store: () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only session file accessors are used.
      ({
        getWorkspaceSessionHostIds: () => ['local'],
        getWorkspaceSession: () => ({
          openFilesByWorktree: { 'folder:parent': [{ filePath: '/quiescence-before/file.md' }] }
        })
      }) as unknown as RuntimeStore
  })
  await expect(guard(homeBot, ['/quiescence-before', '/quiescence-after'])).rejects.toThrow(
    'editor files'
  )
})

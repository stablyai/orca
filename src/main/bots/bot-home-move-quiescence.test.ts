import { expect, it, vi } from 'vitest'
import { rebaseAgentSessionRecordBotHome } from '../runtime/agent-session/records/agent-session-record-launch-directory'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { botHomeMoveQuiescence } from './bot-home-move-quiescence'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { Bot } from '../../shared/bot-types'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'

const { records, updateRecord, ptys } = vi.hoisted(() => ({
  records: new Array<AgentSessionRecord>(),
  updateRecord: vi.fn(),
  ptys: new Map<string, { worktreeId: string }>()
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
  const release = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only the refusal fields are read.
  records.splice(0, records.length, {
    sessionId: 'pinned-home-id',
    conversationName: 'Home',
    location: { workspaceId: folderWorkspaceKey('workspace') },
    lease: { claimStatus: 'claimed', ownerProcess: 'still-alive' }
  } as AgentSessionRecord)
  const guard = botHomeMoveQuiescence({
    acquire: async () => release,
    ensureHost: async () => {},
    ptys: () => new Map(),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The refusal exits before reading the runtime store.
    store: () => ({}) as RuntimeStore
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: This refusal reads only folderWorkspaceId and optional shares.
  await expect(guard({ folderWorkspaceId: 'workspace' } as Bot)).rejects.toThrow(
    'Home (pinned-home-id)'
  )
  expect(release).toHaveBeenCalledOnce()
  records.splice(0)
})

function homeRecord(path = '/bots/before'): AgentSessionRecord {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only location, lease, provider lineage and pin are read by the move guard.
  return {
    sessionId: 'home',
    location: {
      workspaceId: folderWorkspaceKey('workspace'),
      executionHostId: 'local',
      workspaceKind: 'folder',
      wslDistro: null
    },
    lease: { claimStatus: 'released', ownerProcess: null, unreconciled: false },
    providerHandleChain: [],
    launchDirectory: path
  } as AgentSessionRecord
}
function moveGuard() {
  return botHomeMoveQuiescence({
    acquire: async () => vi.fn(),
    ensureHost: async () => {},
    ptys: () => ptys,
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only the owner presence is tested.
  record.lease.ownerProcess = {} as AgentSessionRecord['lease']['ownerProcess']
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only the origin is read by admission.
  record.providerHandleChain = [{ origin: 'adopted' }] as AgentSessionRecord['providerHandleChain']
  records.splice(0, records.length, record)
  updateRecord.mockReset()
  await expect(moveGuard()(homeBot, ['/bots/before', '/bots/after'])).rejects.toThrow(
    'adopted chat'
  )
  expect(updateRecord).not.toHaveBeenCalled()
  expect(records[0]).toEqual(record)
  records.splice(0)
})

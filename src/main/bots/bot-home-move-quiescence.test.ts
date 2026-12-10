import { expect, it, vi } from 'vitest'
import { rebaseAgentSessionRecordBotHome } from '../runtime/agent-session/records/agent-session-record-launch-directory'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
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
  const release = vi.fn<() => void>()
  const home = homeRecord()
  home.lease = agentSessionLeaseFixture({ sessionId: home.sessionId })
  home.conversationName = 'Home'
  records.splice(0, records.length, home)
  const guard = botHomeMoveQuiescence({
    acquire: async () => release,
    ensureHost: async () => {},
    ptys: () => new Map(),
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

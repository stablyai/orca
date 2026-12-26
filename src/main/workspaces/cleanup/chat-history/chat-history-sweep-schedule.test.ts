import { afterEach, expect, it, vi } from 'vitest'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import { ChatHistorySweepSchedule } from './chat-history-sweep-schedule'
import { deleteChatHistoryOfDeletedWorkspaces } from './deleted-workspace-chat-history'
import { listHostNativeChats } from './deleted-workspace-native-chats'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'

vi.mock('./deleted-workspace-chat-history', () => ({
  deleteChatHistoryOfDeletedWorkspaces: vi.fn()
}))
vi.mock('./deleted-workspace-native-chats', () => ({ listHostNativeChats: vi.fn() }))
vi.mock('../../../telemetry/deleted-chats-telemetry', () => ({
  reportChatHistoryCleanupRun: () => {}
}))

const empty = { deleted: 0, failed: 0, freedBytes: 0 }
const swept = { transcripts: empty, orcaChats: empty }
const selected = new Map([['chat', { bytes: 1024, lastUsedAt: 1 }]])

function fixture() {
  const settings = {
    deleteAgentTranscriptsWithWorkspace: true,
    deleteOrcaChatsWithWorkspace: false
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only settings are read by the schedule.
  const store = { getSettings: () => settings } as unknown as RuntimeStore
  const abort = new AbortController()
  const schedule = new ChatHistorySweepSchedule(store, abort.signal, () => null)
  vi.mocked(deleteChatHistoryOfDeletedWorkspaces).mockReset().mockResolvedValue(swept)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the selected chat check reads only these fields.
  const chat = { sessionId: 'chat', createdAt: 1 } as AgentSessionRecord
  vi.mocked(listHostNativeChats).mockReturnValue([chat])
  return { settings, schedule, abort, replyBy: Date.now() + 600_000 }
}

afterEach(() => vi.useRealTimers())

it('does not start deleting until the settings write resolves, and leaves chats if it fails', async () => {
  const { schedule, settings, replyBy } = fixture()
  const write = Promise.withResolvers<void>()
  const writing = Promise.withResolvers<void>()
  const result = schedule.deleteOrcaChats(selected, replyBy, () => {
    writing.resolve()
    return write.promise
  })
  await writing.promise
  expect(deleteChatHistoryOfDeletedWorkspaces).not.toHaveBeenCalled()
  write.reject(new Error('Settings write failed'))
  expect(await result).toEqual({ status: 'failed' })
  expect(settings.deleteOrcaChatsWithWorkspace).toBe(false)
  expect(deleteChatHistoryOfDeletedWorkspaces).not.toHaveBeenCalled()
})

it('refuses a confirmation that expired behind a transcript sweep', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const { schedule, settings, replyBy } = fixture()
  const started = Promise.withResolvers<void>()
  const transcriptSweep = Promise.withResolvers<typeof swept>()
  vi.mocked(deleteChatHistoryOfDeletedWorkspaces).mockImplementationOnce(() => {
    started.resolve()
    return transcriptSweep.promise
  })
  const scheduled = schedule.sweepIfDue('startup', Date.now())
  await started.promise
  const result = schedule.deleteOrcaChats(selected, replyBy, async () => {
    settings.deleteOrcaChatsWithWorkspace = true
  })
  vi.setSystemTime(replyBy)
  transcriptSweep.resolve(swept)
  await scheduled
  expect(await result).toEqual({ status: 'failed' })
  expect(settings.deleteOrcaChatsWithWorkspace).toBe(false)
  expect(deleteChatHistoryOfDeletedWorkspaces).toHaveBeenCalledTimes(1)
})

it('forwards and clears the idle continuation cursor across budgeted sweeps', async () => {
  const { schedule, settings } = fixture()
  Object.assign(settings, { deleteIdleOrcaChatsAfterDays: 7 })
  const cursor = { createdAt: 1_000, sessionId: 'chat-retained' }
  vi.mocked(deleteChatHistoryOfDeletedWorkspaces)
    .mockResolvedValueOnce({ ...swept, idleResumeAfter: cursor })
    .mockResolvedValueOnce(swept)

  await schedule.sweepIfDue('startup', 10_000)
  expect(schedule.hourlyDueAt()).toBe(0)

  await schedule.sweepIfDue('hourly', 20_000)
  expect(
    vi.mocked(deleteChatHistoryOfDeletedWorkspaces).mock.calls[1]?.[3]?.idleResumeAfter
  ).toEqual(cursor)
  expect(schedule.hourlyDueAt()).toBeGreaterThan(20_000)
})

it('resets the idle continuation cursor when the retention window changes', async () => {
  const { schedule, settings } = fixture()
  Object.assign(settings, { deleteIdleOrcaChatsAfterDays: 30 })
  const cursor = { createdAt: 1_000, sessionId: 'chat-retained' }
  vi.mocked(deleteChatHistoryOfDeletedWorkspaces)
    .mockResolvedValueOnce({ ...swept, idleResumeAfter: cursor })
    .mockResolvedValueOnce(swept)

  await schedule.sweepIfDue('startup', 10_000)
  Object.assign(settings, { deleteIdleOrcaChatsAfterDays: 7 })
  await schedule.sweepIfDue('settings', 20_000)

  expect(
    vi.mocked(deleteChatHistoryOfDeletedWorkspaces).mock.calls[1]?.[3]?.idleResumeAfter
  ).toBeUndefined()
})

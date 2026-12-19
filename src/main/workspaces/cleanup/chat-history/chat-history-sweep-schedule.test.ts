import { afterEach, expect, it, vi } from 'vitest'
import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import { ProfileStateWriterError } from '../../../persistence/profile-state/writer/profile-state-writer-errors'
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

it('reports that the setting outcome is unknown when its writer loses the reply', async () => {
  const { schedule, replyBy, settings } = fixture()
  const result = await schedule.deleteOrcaChats(selected, replyBy, async () => {
    settings.deleteOrcaChatsWithWorkspace = true
    throw new ProfileStateWriterError('worker-exit', 'Write reply lost', 'indeterminate')
  })
  expect(result).toEqual({ status: 'setting-unknown' })
  expect(deleteChatHistoryOfDeletedWorkspaces).not.toHaveBeenCalled()
})

it('reports background cleanup only when the host has a deletion in flight', async () => {
  vi.useFakeTimers()
  const { schedule, replyBy, settings } = fixture()
  const started = Promise.withResolvers<void>()
  const work = Promise.withResolvers<typeof swept>()
  vi.mocked(deleteChatHistoryOfDeletedWorkspaces).mockImplementation(
    (_store, _signal, _ids, options) => {
      options!.orcaChatDeletion!.started('chat')
      started.resolve()
      return work.promise
    }
  )
  const result = schedule.deleteOrcaChats(selected, replyBy, async () => {
    settings.deleteOrcaChatsWithWorkspace = true
  })
  await started.promise
  await vi.advanceTimersByTimeAsync(15 * 60_000)
  expect(await result).toEqual({ status: 'still-deleting' })
  work.resolve(swept)
})

it('counts an acknowledged commit when the sweep stops before finishing post-commit cleanup', async () => {
  const { schedule, replyBy, abort } = fixture()
  vi.mocked(deleteChatHistoryOfDeletedWorkspaces).mockImplementation(
    async (_store, _signal, _ids, options) => {
      options!.orcaChatDeletion!.started('chat')
      options!.orcaChatDeletion!.settled('chat', true)
      abort.abort()
      return swept
    }
  )
  expect(await schedule.deleteOrcaChats(selected, replyBy, async () => {})).toEqual({
    status: 'done',
    deleted: 1,
    bytes: 1024,
    left: 0
  })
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

it('reports the chats as not checked when the sweep throws before deleting them', async () => {
  const { schedule, replyBy, settings } = fixture()
  vi.mocked(deleteChatHistoryOfDeletedWorkspaces).mockRejectedValue(
    new Error('Previous sweep is still stopping')
  )
  expect(
    await schedule.deleteOrcaChats(selected, replyBy, async () => {
      settings.deleteOrcaChatsWithWorkspace = true
    })
  ).toEqual({ status: 'not-checked', left: 1 })
})

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  SESSION,
  deferredCalls,
  flush,
  mocks,
  okSubmission,
  send
} from '@/components/native-chat/session/structured/delivery/structured-agent-session-message-sender.test-fixture'
import { resetStructuredAgentSessionSendsForTests } from '@/components/native-chat/session/structured/delivery/structured-agent-session-message-sender'
import { getStructuredAgentSessionPendingSends } from '@/components/native-chat/session/structured/delivery/structured-agent-session-pending-sends'
import { noteStructuredAgentSessionFence } from '@/components/native-chat/session/structured/delivery/structured-agent-session-send-attempt'
import { structuredAgentSessionHostSupports } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-support'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { makeStructuredChatTab } from '@/store/slices/tabs/tab-group.test-fixture'
import { useAppStore } from '@/store'
import { sendMessageToAgent } from './agent-message-send'
import { publishBots, setBotHostListing, markBotsListFailed } from '@/lib/bot-catalog-snapshot'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'
import * as catalog from '@/lib/bot-catalog'

const worktreeId = 'folder:home'
const pending = () => getStructuredAgentSessionPendingSends(SESSION)
const annotate = (notesCurrent = () => true) =>
  sendMessageToAgent({
    worktreeId,
    target: { kind: 'structured-session', sessionId: SESSION },
    prompt: 'annotation',
    notesCurrent
  })

beforeEach(() => {
  mocks.call.mockReset()
  noteStructuredAgentSessionFence(SESSION, 4)
  useAppStore.setState({
    settings: {
      ...getDefaultSettings('/home/test'),
      botsEnabled: true,
      nativeChatQueueFollowUps: true,
      botFollowUps: 'steer'
    },
    unifiedTabsByWorktree: {
      [worktreeId]: [
        makeStructuredChatTab({
          id: 'chat',
          entityId: SESSION,
          worktreeId,
          executionHostId: 'local'
        })
      ]
    }
  })
  setBotHostListing({ hosts: [{ hostId: 'local', state: 'live' }], updateNeeded: [] })
})

afterEach(() => {
  vi.restoreAllMocks()
  resetStructuredAgentSessionSendsForTests()
  setBotHostListing({ hosts: [], updateNeeded: [] })
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('keeps the annotation ahead of later typing while queue support is unknown', async () => {
  publishBots([], { threadReplies: false, webhooks: false }, 'local')
  const probe = Promise.withResolvers<boolean>()
  vi.mocked(structuredAgentSessionHostSupports).mockReturnValueOnce(probe.promise)
  const calls = deferredCalls()
  const note = annotate()
  const later = send('later')
  await flush()
  expect(pending().map((row) => row.issued)).toEqual([false, false])
  probe.resolve(true)
  await vi.waitFor(() => expect(pending().map((row) => row.issued)).toEqual([true, false]))
  const first = pending()[0]!
  expect(first.delivery).toBe('queue-if-active')
  calls[0]!.resolve(okSubmission(first.clientMessageId, 'accepted'))
  expect((await note).status).toBe('sent')
  await vi.waitFor(() =>
    expect(pending().find((row) => row.clientMessageId === later.clientMessageId)?.issued).toBe(
      true
    )
  )
  calls[1]!.resolve(okSubmission(later.clientMessageId, 'accepted'))
  expect(await later.outcome).toBe('recorded')
})

it('drops an edited annotation after a predecessor and releases the next send', async () => {
  publishBots([], { threadReplies: false, webhooks: false }, 'local')
  const calls = deferredCalls()
  const first = send('first')
  let current = true
  const note = annotate(() => current)
  const later = send('later')
  await vi.waitFor(() => expect(pending()[1]?.delivery).toBe('queue-if-active'))
  current = false
  calls[0]!.resolve(okSubmission(first.clientMessageId, 'accepted'))
  expect((await note).status).toBe('not-ready')
  await vi.waitFor(() =>
    expect(pending().find((row) => row.clientMessageId === later.clientMessageId)?.issued).toBe(
      true
    )
  )
  calls[1]!.resolve(okSubmission(later.clientMessageId, 'accepted'))
  expect(await later.outcome).toBe('recorded')
})

it('waits for the restored bot before deciding whether to queue', async () => {
  const listing = Promise.withResolvers<void>()
  vi.spyOn(catalog, 'refreshBotHost').mockReturnValue(listing.promise)
  const calls = deferredCalls()
  const note = annotate()
  await flush()
  expect(pending()[0]?.issued).toBe(false)
  publishBots(
    [makeTestBot({ folderWorkspaceId: 'home', chatSessionId: SESSION })],
    { threadReplies: false, webhooks: false },
    'local'
  )
  listing.resolve()
  await vi.waitFor(() => expect(pending()[0]?.issued).toBe(true))
  expect(pending()[0]?.delivery).toBeUndefined()
  calls[0]!.resolve(okSubmission(pending()[0]!.clientMessageId, 'accepted'))
  expect((await note).status).toBe('sent')
})

it('does not guess the preference when a failed catalog remains unavailable', async () => {
  markBotsListFailed('local')
  vi.spyOn(catalog, 'refreshBotHost').mockResolvedValue(undefined)
  expect((await annotate()).status).toBe('not-ready')
  expect(pending()).toEqual([])
})

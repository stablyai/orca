// @vitest-environment happy-dom

import { act, cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NativeChatMessageList } from '../../../NativeChatMessageList'
import type { NativeChatLiveSession } from '../../terminal/read/native-chat-live-session-contract'
import type { NativeChatMessage } from '../../../../../../../shared/native-chat/native-chat-types'
import type { NativeChatDeliveryNotice } from '../../../messages/rows/NativeChatMessageRow'
import { agentJournalSubmissionKey } from '../../../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { noteClaudeSendReceived } from './claude-send-receipts'
import { TooltipProvider } from '@/components/ui/tooltip'
import type * as StreamedSlotsModule from '../../../conversation/slots/native-chat-transcript-streamed-slots'

type StreamedSlots = typeof StreamedSlotsModule

const counts = vi.hoisted(() => ({ slotBuilds: 0 }))
vi.mock('../../../conversation/slots/native-chat-transcript-streamed-slots', async (actual) => {
  const real = await actual<StreamedSlots>()
  return {
    ...real,
    createNativeChatStreamedTranscript: () => {
      const build = real.createNativeChatStreamedTranscript()
      return (...args: Parameters<typeof build>) => {
        counts.slotBuilds += 1
        return build(...args)
      }
    }
  }
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

// happy-dom lays nothing out; give every box a size so the transcript window draws its tail.
function laidOut(): void {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement
  ) {
    return new DOMRect(0, 0, 600, this.hasAttribute('data-index') ? 1 : 100_000)
  })
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100_000)
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(100_000)
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(600)
}

let clock = 0
function row(id: string, role: NativeChatMessage['role'], text: string): NativeChatMessage {
  return {
    id,
    role,
    source: 'transcript',
    timestamp: (clock += 1),
    blocks: [{ type: 'text', text }]
  }
}

function chat(rows: number, refusals: number, clientMessageId: string) {
  const messages: NativeChatMessage[] = []
  const notices = new Map<string, NativeChatDeliveryNotice>()
  for (let i = 0; i < rows; i++) {
    const id = agentJournalSubmissionKey(`old-${clientMessageId}-${i}`)
    messages.push(row(id, 'user', `ask ${i}`), row(`reply-${i}`, 'assistant', `answer ${i}`))
    if (i < refusals) {
      notices.set(id, { text: 'Not sent' })
    }
  }
  const sendKey = agentJournalSubmissionKey(clientMessageId)
  messages.push(row(sendKey, 'user', 'new ask'))
  notices.set(sendKey, { sending: true })
  const session: NativeChatLiveSession = {
    messages,
    agent: 'claude',
    sessionId: 'chat-1',
    status: 'ready',
    readPhase: 'ready',
    hasMore: false,
    loadingEarlier: false,
    olderHistoryGeneration: 0,
    loadEarlier: async () => 'applied'
  }
  return { session, notices }
}

describe.each([100, 1_000])('a receipt in a %i-row chat', (size) => {
  it('wakes only its row and the working line', () => {
    laidOut()
    const clientMessageId = `send-${size}`
    const { session, notices } = chat(size, size, clientMessageId)
    let parentRenders = 0
    function Pane(): React.JSX.Element {
      parentRenders += 1
      return (
        <NativeChatMessageList
          session={session}
          isWorking
          expandSignal={false}
          deliveryNotices={notices}
        />
      )
    }
    const view = render(
      <TooltipProvider>
        <Pane />
      </TooltipProvider>
    )
    const shown = (): { sending: boolean; working: boolean } => ({
      sending: view.container.textContent?.includes('Sending…') === true,
      working: view.container.querySelector('[data-native-chat-turn-activity]') !== null
    })
    expect(shown()).toEqual({ sending: true, working: false })
    expect(counts.slotBuilds).toBeGreaterThan(0)
    const settled = { parentRenders, slotBuilds: counts.slotBuilds, notices: [...notices] }

    // Someone else's receipt changes nothing: no timing, no Working, no rebuild.
    act(() => noteClaudeSendReceived(`elsewhere-${size}`))
    expect(shown()).toEqual({ sending: true, working: false })

    act(() => noteClaudeSendReceived(clientMessageId))
    expect(shown()).toEqual({ sending: false, working: true })
    expect(view.container.textContent).not.toMatch(/Work(ing|ed) for/)
    expect({ parentRenders, slotBuilds: counts.slotBuilds, notices: [...notices] }).toEqual(settled)
  })
})

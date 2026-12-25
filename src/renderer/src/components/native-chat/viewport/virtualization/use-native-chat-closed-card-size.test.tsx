// @vitest-environment happy-dom

import { useRef } from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { webhookRuleId } from '#shared/connector-webhook-contract'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { foldAutomationRunCards } from '#shared/native-chat/transcript/native-chat-transcript-projection'
import { buildNativeChatTranscriptSlots } from '../../conversation/slots/native-chat-transcript-slots'
import { NATIVE_CHAT_ONE_LINE_ROW_PX } from './native-chat-row-height-estimate'
import { useNativeChatTranscriptWindow } from './use-native-chat-transcript-window'

afterEach(cleanup)

const saved = (id: string): NativeChatMessage => ({
  id,
  role: 'system',
  source: 'transcript',
  timestamp: 1,
  blocks: [],
  automationSaved: {
    change: 'updated',
    automation: {
      id: 'hooked',
      name: 'Failed payment follow-up',
      enabled: true,
      nextRunAt: 0,
      updatedAt: 0,
      dtstart: 0,
      rrule: '',
      workspaceId: null,
      on: [{ id: webhookRuleId('wh_CreatedCreatedCr'), source: 'webhook', event: 'call' }]
    }
  }
})

function slotsOf(messages: NativeChatMessage[]) {
  return buildNativeChatTranscriptSlots({
    messages,
    turnKeys: messages.map((message) => message.id),
    liveTurnKey: undefined,
    receipts: new Map(),
    turnStatuses: { active: null, completedByTurn: {} },
    turnDiffs: new Map(),
    expandedTurnKeys: new Set(),
    isWorking: false,
    lifecycleWorking: false
  })
}

// Taller than any estimate, so a kept measurement shows in the total.
const MEASURED = 500

it('drops the measured height of a webhook card that a later save closed', () => {
  let totalSize = 0
  function List({ messages, mounted }: { messages: NativeChatMessage[]; mounted: boolean }) {
    const scrollRef = useRef<HTMLDivElement>(null)
    const slots = useRef(new Map<NativeChatMessage[], ReturnType<typeof slotsOf>>())
    if (!slots.current.has(messages)) {
      slots.current.set(messages, slotsOf(messages))
    }
    const list = useNativeChatTranscriptWindow({
      scrollRef,
      slots: slots.current.get(messages)!,
      isVisible: true,
      revealIndex: -1
    })
    totalSize = list.totalSize
    return (
      <div ref={scrollRef}>
        {mounted ? (
          <div
            data-index={0}
            ref={(node) => {
              if (node) {
                node.getBoundingClientRect = () => new DOMRect(0, 0, 800, MEASURED)
                Object.defineProperty(node, 'offsetHeight', { value: MEASURED })
                list.measureRow(node)
              }
            }}
          />
        ) : null}
      </div>
    )
  }
  const first = [saved('created')]
  const view = render(<List messages={first} mounted />)
  view.rerender(<List messages={first} mounted={false} />)
  expect(totalSize).toBe(MEASURED)

  // The reader has scrolled past the row when the newer save arrives.
  const next = foldAutomationRunCards([...first, saved('edit')])
  view.rerender(<List messages={next} mounted={false} />)
  const [closed, card] = slotsOf(next)
  expect(closed!.estimatedHeight).toBe(NATIVE_CHAT_ONE_LINE_ROW_PX)
  const gap = totalSize - closed!.estimatedHeight - card!.estimatedHeight
  expect(gap).toBeGreaterThanOrEqual(0)
  expect(gap).toBeLessThan(40)
})

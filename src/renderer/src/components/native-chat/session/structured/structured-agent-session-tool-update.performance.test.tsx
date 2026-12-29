// @vitest-environment happy-dom
// Guards #69447: an in-place tool update keeps I/O at zero and preserves incremental
// transcript revision metadata so message projection does not rescan history at N and 10N.
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentJournalItemKey } from '../../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  AGENT_SESSION_RESTART_CONTINUATION_MESSAGE,
  AGENT_SESSION_RESTART_CONTINUATION_NOTE
} from '../../../../../../shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'
import { RESTART_CONTINUATION_ROW_PREFIX } from '../../../../../../shared/agent-session/lifecycle/stopping/agent-session-stop-row-identity'
import type * as RevisedInPlaceLists from '../../../../../../shared/agent-session/view/revised-in-place-lists'
import { noteRevisedInPlace } from '../../../../../../shared/agent-session/view/revised-in-place-lists'
import {
  countIo,
  expectIoAtScale
} from '../../../../../../shared/testing/operation-count.test-support'
import * as desktopProjection from '@/runtime/native-chat/session-read/structured-agent-session-message-projection'
import { useStructuredAgentSessionTranscript } from './use-structured-agent-session-transcript'

const scanProbe = vi.hoisted(() => ({
  calls: 0,
  visited: 0
}))

vi.mock(
  '../../../../../../shared/agent-session/view/revised-in-place-lists',
  async (importOriginal) => {
    const actual = await importOriginal<typeof RevisedInPlaceLists>()
    return {
      ...actual,
      positionsRevisedFrom: (
        items: readonly object[],
        previous: readonly object[]
      ): readonly number[] | undefined => {
        const positions = actual.positionsRevisedFrom(items, previous)
        scanProbe.calls += 1
        scanProbe.visited += positions ? positions.length : previous.length
        return positions
      }
    }
  }
)

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async () => {
  const { wrapIo } = await import('../../../../../../shared/testing/operation-count.test-support')
  return {
    callRuntimeRpc: wrapIo('rpc', async () => ({}))
  }
})

const TARGET = { kind: 'local' as const }
const EMPTY_SUBMISSIONS: never[] = []
const EMPTY_SENDS: never[] = []
const EMPTY_HELD: never[] = []
const EMPTY_CHAT_META = {
  queuedMessages: null,
  queuePause: null,
  submissions: EMPTY_SUBMISSIONS,
  sendsWait: true
}

function makeTranscript(size: number): AgentJournalRenderItem[] {
  const items: AgentJournalRenderItem[] = [
    {
      itemId: 'restart-prompt',
      sequence: 1,
      observedAt: 1,
      revision: 1,
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: AGENT_SESSION_RESTART_CONTINUATION_MESSAGE }]
      }
    },
    {
      itemId: agentJournalItemKey({
        provider: 'orca',
        clientMessageId: `${RESTART_CONTINUATION_ROW_PREFIX}1`
      }),
      sequence: 2,
      observedAt: 2,
      revision: 1,
      body: {
        kind: 'status',
        text: AGENT_SESSION_RESTART_CONTINUATION_NOTE,
        tone: 'notice'
      }
    }
  ]
  for (let i = 0; i < size; i += 1) {
    const seq = i + 3
    items.push({
      itemId: `tool-${i}`,
      sequence: seq,
      observedAt: seq,
      revision: 1,
      body: {
        kind: 'tool-call',
        callId: `call-${i}`,
        name: 'Read',
        state: i === size - 1 ? 'running' : 'completed',
        input: { path: `file-${i}.ts` }
      }
    })
  }
  return items
}

describe('tool update transcript scan contract (#69447)', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('keeps I/O at zero and scans only the revised tool row at N and 10N items', async () => {
    const io = countIo()
    let projectedItems = 0
    const origProject = desktopProjection.desktopStructuredTranscript.messages
    vi.spyOn(desktopProjection.desktopStructuredTranscript, 'messages').mockImplementation(
      (items) => {
        projectedItems += items.length
        return origProject(items)
      }
    )

    try {
      await expectIoAtScale(
        (size) => {
          const initialItems = makeTranscript(size)
          const loadOlder = vi.fn(async () => 'exhausted' as const)
          const hook = renderHook(
            ({ journalItems }: { journalItems: readonly AgentJournalRenderItem[] }) =>
              useStructuredAgentSessionTranscript({
                target: TARGET,
                sessionId: `session-${size}`,
                epoch: null,
                agentName: 'Claude',
                live: {
                  chat: { ...EMPTY_CHAT_META, journalItems },
                  sends: EMPTY_SENDS,
                  isWorking: true,
                  held: EMPTY_HELD,
                  hasOlder: false,
                  loadingOlder: false,
                  olderHistoryGeneration: 0,
                  loadOlder
                }
              }),
            { initialProps: { journalItems: initialItems } }
          )
          const beforeTranscript = hook.result.current.transcriptItems
          projectedItems = 0
          scanProbe.calls = 0
          scanProbe.visited = 0
          return { hook, initialItems, beforeTranscript }
        },
        ({ hook, initialItems, beforeTranscript }) => {
          const lastIndex = initialItems.length - 1
          const current = initialItems[lastIndex]!
          const updated: AgentJournalRenderItem = {
            ...current,
            revision: current.revision + 1,
            body:
              current.body.kind === 'tool-call'
                ? { ...current.body, state: 'completed' }
                : current.body
          }
          const nextItems = initialItems.slice()
          nextItems[lastIndex] = updated
          noteRevisedInPlace(nextItems, initialItems, [lastIndex])

          act(() => {
            hook.rerender({ journalItems: nextItems })
          })

          // If message projection bypassed positionsRevisedFrom to walk previous.items.keys(), count a full scan.
          const scannedPositions = scanProbe.calls > 0 ? scanProbe.visited : beforeTranscript.length
          expect(scanProbe.calls).toBe(1)
          expect(scannedPositions).toBe(1)
          expect(projectedItems).toBe(2)
        },
        {
          n: 10,
          ceiling: { fs: 0, rpc: 0, sql: 0 },
          io,
          cleanup: ({ hook }) => {
            hook.unmount()
          }
        }
      )
    } finally {
      io.restore()
    }
  })
})

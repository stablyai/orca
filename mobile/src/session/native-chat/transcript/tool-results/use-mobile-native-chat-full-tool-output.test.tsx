import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { NativeChatToolResultBlock } from '../../../../../../src/shared/native-chat/native-chat-types'
import type { AgentJournalRenderItem } from '../../../../../../src/shared/agent-session/journal/agent-session-journal-types'
import { createFakeRpcClient } from '../../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { MobileNativeChatVisualSource } from '../../visual/mobile-native-chat-visual-read'
import type * as ItemReadModule from '../projection/mobile-native-chat-item-read'
import { MobileNativeChatItemSourceContext } from '../projection/mobile-native-chat-item-read'

const readItem =
  vi.fn<
    (source: MobileNativeChatVisualSource, itemId: string) => Promise<AgentJournalRenderItem | null>
  >()

vi.mock('../projection/mobile-native-chat-item-read', async (importOriginal) => {
  const actual = await importOriginal<typeof ItemReadModule>()
  return {
    ...actual,
    readMobileNativeChatItem: (source: MobileNativeChatVisualSource, itemId: string) =>
      readItem(source, itemId)
  }
})

const { useMobileNativeChatFullToolOutput } =
  await import('./use-mobile-native-chat-full-tool-output')

let renderer: ReactTestRenderer | null = null
afterEach(() => {
  act(() => renderer?.unmount())
  renderer = null
  readItem.mockReset()
})

function fullOutputItem(itemId: string, head: string): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence: 1,
    observedAt: 1_000,
    body: {
      kind: 'tool-call',
      callId: 'call-1',
      name: 'Bash',
      input: { command: 'pnpm test' },
      state: 'completed',
      output: { head, truncated: false, byteLength: head.length, digest: 'sha256:test' }
    }
  }
}

describe('useMobileNativeChatFullToolOutput', () => {
  it('updates shared full text after retrying a failed automatic read (STA-29645)', async () => {
    const client = createFakeRpcClient()
    const body: NativeChatToolResultBlock = {
      type: 'tool-result',
      callId: 'call-1',
      output: 'clipped head… (500 bytes)',
      fullOutputItemId: 'item-1',
      isError: false
    }

    let latest: ReturnType<typeof useMobileNativeChatFullToolOutput> | null = null
    function Harness({ open }: { open: boolean }) {
      latest = useMobileNativeChatFullToolOutput(body, open)
      return null
    }

    readItem.mockRejectedValueOnce(new Error('offline'))
    await act(async () => {
      renderer = create(
        createElement(
          MobileNativeChatItemSourceContext.Provider,
          { value: { client, sessionId: 'sess-1' } },
          createElement(Harness, { open: true })
        )
      )
    })

    expect(latest!.whole).toBe(false)
    expect(latest!.headOnly).toBe(true)
    expect(latest!.text).toBe('clipped head… (500 bytes)')

    let resolveRetry!: (item: AgentJournalRenderItem | null) => void
    readItem.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRetry = resolve
        })
    )

    await act(async () => {
      latest!.retry()
    })
    expect(latest!.loading).toBe(true)

    await act(async () => {
      resolveRetry(fullOutputItem('item-1', 'complete full output text'))
    })

    expect(latest!.loading).toBe(false)
    expect(latest!.whole).toBe(true)
    expect(latest!.headOnly).toBe(false)
    expect(latest!.text).toBe('complete full output text')
  })

  it('keeps loaded full output across source wrapper churn and body identity updates (STA-29644)', async () => {
    const client = createFakeRpcClient()
    const bodyA: NativeChatToolResultBlock = {
      type: 'tool-result',
      callId: 'call-1',
      output: 'clipped head… (500 bytes)',
      fullOutputItemId: 'item-1',
      isError: false
    }
    const bodyB: NativeChatToolResultBlock = { ...bodyA }

    let latest: ReturnType<typeof useMobileNativeChatFullToolOutput> | null = null
    function Harness({ body, open }: { body: NativeChatToolResultBlock; open: boolean }) {
      latest = useMobileNativeChatFullToolOutput(body, open)
      return null
    }

    readItem.mockResolvedValueOnce(fullOutputItem('item-1', 'complete full output text'))
    await act(async () => {
      renderer = create(
        createElement(
          MobileNativeChatItemSourceContext.Provider,
          { value: { client, sessionId: 'sess-1' } },
          createElement(Harness, { body: bodyA, open: true })
        )
      )
    })

    expect(latest!.text).toBe('complete full output text')
    expect(latest!.whole).toBe(true)

    // Subsequent renders with new source wrapper and new body object carrying the same itemId must
    // preserve loaded content even if a later read would fail.
    readItem.mockRejectedValue(new Error('offline'))
    await act(async () => {
      renderer!.update(
        createElement(
          MobileNativeChatItemSourceContext.Provider,
          { value: { client, sessionId: 'sess-1' } },
          createElement(Harness, { body: bodyB, open: true })
        )
      )
    })

    expect(latest!.whole).toBe(true)
    expect(latest!.text).toBe('complete full output text')
  })
})

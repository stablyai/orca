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

function fullOutputItem(
  itemId: string,
  head: string,
  options?: { truncated?: boolean; byteLength?: number; state?: 'running' | 'completed' }
): AgentJournalRenderItem {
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
      state: options?.state ?? 'completed',
      output: {
        head,
        truncated: options?.truncated ?? false,
        byteLength: options?.byteLength ?? head.length,
        digest: 'sha256:test'
      }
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

  it('re-reads when the same item publishes a new output revision or settles while open (STA-29826)', async () => {
    const client = createFakeRpcClient()
    const rev1Body: NativeChatToolResultBlock = {
      type: 'tool-result',
      callId: 'call-1',
      output: 'running head\n… (80000 bytes)',
      fullOutputItemId: 'item-1',
      isError: false
    }
    const rev2Body: NativeChatToolResultBlock = {
      type: 'tool-result',
      callId: 'call-1',
      output: 'running head\n… (120000 bytes)',
      fullOutputItemId: 'item-1',
      isError: false
    }

    let latest: ReturnType<typeof useMobileNativeChatFullToolOutput> | null = null
    function Harness({
      body,
      open,
      status
    }: {
      body: NativeChatToolResultBlock
      open: boolean
      status: 'running' | 'done' | 'failed' | 'stopped' | null
    }) {
      latest = useMobileNativeChatFullToolOutput(body, open, status)
      return null
    }

    readItem.mockResolvedValueOnce(
      fullOutputItem('item-1', 'earlier running preview', {
        truncated: true,
        byteLength: 80_000,
        state: 'running'
      })
    )
    await act(async () => {
      renderer = create(
        createElement(
          MobileNativeChatItemSourceContext.Provider,
          { value: { client, sessionId: 'sess-1' } },
          createElement(Harness, { body: rev1Body, open: true, status: 'running' })
        )
      )
    })

    expect(readItem).toHaveBeenCalledTimes(1)
    expect(latest!.whole).toBe(true)
    expect(latest!.text).toBe('earlier running preview')
    expect(latest!.partial).not.toBeNull()

    // Checkpoint while still running starts a new read and drops stale rev 1 output immediately.
    let resolveRev2!: (item: AgentJournalRenderItem | null) => void
    readItem.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRev2 = resolve
        })
    )

    await act(async () => {
      renderer!.update(
        createElement(
          MobileNativeChatItemSourceContext.Provider,
          { value: { client, sessionId: 'sess-1' } },
          createElement(Harness, { body: rev2Body, open: true, status: 'running' })
        )
      )
    })

    expect(readItem).toHaveBeenCalledTimes(2)
    expect(latest!.loading).toBe(true)
    expect(latest!.whole).toBe(false)
    expect(latest!.text).toBe(rev2Body.output)
    expect(latest!.partial).toBeNull()

    // Step settles before rev 2 resolves (even with identical clipped head text): rev 3 cancels rev 2.
    let resolveRev3!: (item: AgentJournalRenderItem | null) => void
    readItem.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRev3 = resolve
        })
    )

    await act(async () => {
      renderer!.update(
        createElement(
          MobileNativeChatItemSourceContext.Provider,
          { value: { client, sessionId: 'sess-1' } },
          createElement(Harness, { body: rev2Body, open: true, status: 'done' })
        )
      )
    })

    expect(readItem).toHaveBeenCalledTimes(3)

    // Out-of-order resolution from superseded rev 2 must be ignored.
    await act(async () => {
      resolveRev2(
        fullOutputItem('item-1', 'stale rev 2 preview', {
          truncated: true,
          byteLength: 120_000,
          state: 'running'
        })
      )
    })
    expect(latest!.loading).toBe(true)
    expect(latest!.whole).toBe(false)

    await act(async () => {
      resolveRev3(fullOutputItem('item-1', 'final completed full output'))
    })

    expect(latest!.loading).toBe(false)
    expect(latest!.whole).toBe(true)
    expect(latest!.text).toBe('final completed full output')
    expect(latest!.partial).toBeNull()
  })

  it('falls back to the newer clipped head and allows retry if a revision re-read fails (STA-29826)', async () => {
    const client = createFakeRpcClient()
    const rev1Body: NativeChatToolResultBlock = {
      type: 'tool-result',
      callId: 'call-1',
      output: 'running head\n… (80000 bytes)',
      fullOutputItemId: 'item-1',
      isError: false
    }
    const rev2Body: NativeChatToolResultBlock = {
      type: 'tool-result',
      callId: 'call-1',
      output: 'settled head\n… (150000 bytes)',
      fullOutputItemId: 'item-1',
      isError: false
    }

    let latest: ReturnType<typeof useMobileNativeChatFullToolOutput> | null = null
    function Harness({
      body,
      status
    }: {
      body: NativeChatToolResultBlock
      status: 'running' | 'done'
    }) {
      latest = useMobileNativeChatFullToolOutput(body, true, status)
      return null
    }

    readItem.mockResolvedValueOnce(
      fullOutputItem('item-1', 'earlier running preview', {
        truncated: true,
        byteLength: 80_000,
        state: 'running'
      })
    )
    await act(async () => {
      renderer = create(
        createElement(
          MobileNativeChatItemSourceContext.Provider,
          { value: { client, sessionId: 'sess-1' } },
          createElement(Harness, { body: rev1Body, status: 'running' })
        )
      )
    })

    expect(latest!.whole).toBe(true)
    expect(latest!.text).toBe('earlier running preview')

    // Re-read on rev 2 fails: must expose rev 2 clipped head (not stale rev 1) and mark headOnly.
    readItem.mockRejectedValueOnce(new Error('offline'))
    await act(async () => {
      renderer!.update(
        createElement(
          MobileNativeChatItemSourceContext.Provider,
          { value: { client, sessionId: 'sess-1' } },
          createElement(Harness, { body: rev2Body, status: 'done' })
        )
      )
    })

    expect(latest!.loading).toBe(false)
    expect(latest!.whole).toBe(false)
    expect(latest!.headOnly).toBe(true)
    expect(latest!.text).toBe(rev2Body.output)
    expect(latest!.partial).toBeNull()

    // Retry recovers rev 2 full output.
    readItem.mockResolvedValueOnce(fullOutputItem('item-1', 'retried final output'))
    await act(async () => {
      latest!.retry()
    })

    expect(latest!.loading).toBe(false)
    expect(latest!.whole).toBe(true)
    expect(latest!.headOnly).toBe(false)
    expect(latest!.text).toBe('retried final output')
  })
})

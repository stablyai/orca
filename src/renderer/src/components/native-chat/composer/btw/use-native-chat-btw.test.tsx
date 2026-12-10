import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NativeChatBtwOverlay } from './NativeChatBtwOverlay'
import { useNativeChatBtw } from './use-native-chat-btw'
import type { AskBtwResult } from '../../../../../../shared/rpc-contract/structured-agent-session/agent-session-btw-params'

function BtwHarness({
  askBtw,
  onStop
}: {
  askBtw: (question: string, signal?: AbortSignal) => Promise<AskBtwResult>
  onStop?: () => void
}) {
  const [draft, setDraft] = useState('')
  const [notice, setNotice] = useState<string | null>(null)
  const btw = useNativeChatBtw({
    structuredTransport: { askBtw },
    draftScopeKey: 'test-scope',
    picker: { clearSkillOrigin: vi.fn() },
    editor: {
      textareaRef: { current: { focus: vi.fn() } },
      setDraft,
      setCaret: vi.fn()
    },
    setNotice
  })

  return (
    <div
      onKeyDown={(event) => {
        if (event.key === 'Escape' && btw.state) {
          event.preventDefault()
          btw.dismiss()
          return
        }
        if (event.key === 'Escape') {
          onStop?.()
        }
      }}
    >
      {btw.state ? <NativeChatBtwOverlay state={btw.state} onDismiss={btw.dismiss} /> : null}
      <input
        data-testid="composer-input"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
      />
      <button type="button" data-testid="submit-btn" onClick={() => btw.consume(draft)}>
        Send
      </button>
      <button
        type="button"
        data-testid="submit-with-image-btn"
        onClick={() =>
          btw.consume(`${draft} [Pasted text](orca-paste:00000000-0000-0000-0000-000000000001)`)
        }
      >
        Send with attachment
      </button>
      {notice ? <div data-testid="notice">{notice}</div> : null}
    </div>
  )
}

describe('useNativeChatBtw & NativeChatBtwOverlay', () => {
  afterEach(() => {
    cleanup()
  })
  it('submits /btw, shows loading and answer, and closes on Escape without triggering stop', async () => {
    let resolveAsk!: (value: AskBtwResult) => void
    const askBtw = vi.fn<(question: string, signal?: AbortSignal) => Promise<AskBtwResult>>(
      () =>
        new Promise<AskBtwResult>((resolve) => {
          resolveAsk = resolve
        })
    )
    const onStop = vi.fn()

    render(<BtwHarness askBtw={askBtw} onStop={onStop} />)

    fireEvent.change(screen.getByTestId('composer-input'), {
      target: { value: '/btw what is running?' }
    })
    fireEvent.click(screen.getByTestId('submit-btn'))

    expect(askBtw).toHaveBeenCalledTimes(1)
    expect(askBtw.mock.calls[0][0]).toBe('what is running?')
    expect(screen.getByTestId('native-chat-btw-overlay')).toBeTruthy()
    expect(screen.getByText('Reading current session state…')).toBeTruthy()

    await act(async () => {
      resolveAsk({ answer: 'Running Bash for 45s.', inFlightTools: 1 })
    })

    expect(screen.getByText('Running Bash for 45s.')).toBeTruthy()
    expect(screen.getByText('1 active')).toBeTruthy()

    // Pressing Escape while overlay is open closes only the overlay, not main Stop.
    fireEvent.keyDown(screen.getByTestId('composer-input'), { key: 'Escape' })
    expect(screen.queryByTestId('native-chat-btw-overlay')).toBeNull()
    expect(onStop).not.toHaveBeenCalled()

    // Pressing Escape when overlay is closed falls through to main Stop.
    fireEvent.keyDown(screen.getByTestId('composer-input'), { key: 'Escape' })
    expect(onStop).toHaveBeenCalledTimes(1)
  })

  it('rejects /btw with image attachments and aborts in-flight call on dismiss', async () => {
    let capturedSignal: AbortSignal | undefined
    const askBtw = vi.fn<(question: string, signal?: AbortSignal) => Promise<AskBtwResult>>(
      (_q, signal) => {
        capturedSignal = signal
        return new Promise<AskBtwResult>(() => {})
      }
    )

    render(<BtwHarness askBtw={askBtw} />)

    fireEvent.change(screen.getByTestId('composer-input'), {
      target: { value: '/btw check screenshot' }
    })
    fireEvent.click(screen.getByTestId('submit-with-image-btn'))

    expect(askBtw).not.toHaveBeenCalled()
    expect(screen.getByTestId('notice').textContent).toBe('Side questions take plain text only.')

    fireEvent.click(screen.getByTestId('submit-btn'))
    expect(askBtw).toHaveBeenCalledTimes(1)
    expect(capturedSignal?.aborted).toBe(false)

    fireEvent.click(screen.getByLabelText('Close side question (Esc)'))
    expect(capturedSignal?.aborted).toBe(true)
    expect(screen.queryByTestId('native-chat-btw-overlay')).toBeNull()
  })
})

import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { it, expect } from 'vitest'
import { useTerminalLivePendingInputFlush } from './use-terminal-live-pending-input-flush'

it('keeps a newer edit in the same field while the previous flush finishes', async () => {
  let input!: ReturnType<typeof useTerminalLivePendingInputFlush>
  let finish!: (value: boolean) => void
  const pending = new Promise<boolean>((resolve) => {
    finish = resolve
  })
  const Field = () => {
    input = useTerminalLivePendingInputFlush({
      activeHandleRef: { current: 'A' },
      activeSessionTabTypeRef: { current: 'terminal' },
      liveInputRef: { current: null },
      sendLiveTerminalInputRef: { current: () => pending },
      setLiveInputCapture: () => {}
    })
    return null
  }
  let tree!: ReactTestRenderer
  await act(async () => {
    tree = create(createElement(Field))
  })
  try {
    const first = input.applyLiveInputMirror('A', 'a', false)
    const flush = input.flushPendingLiveInputText('A')
    const next = input.applyLiveInputMirror('A', 'ab', false)
    finish(true)
    await Promise.all([first, next])
    expect(await flush).toBe(false)
    expect(input.sentLiveInputTextRef.current).toBe('ab')
    expect(await input.flushPendingLiveInputText('A')).toBe(true)
    expect(input.sentLiveInputTextRef.current).toBe('')
  } finally {
    await act(async () => tree.unmount())
  }
})

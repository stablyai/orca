// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { BotMemoryList } from './BotMemoryList'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

afterEach(cleanup)

describe('BotMemoryList double-submit guard', () => {
  it('calls edits.add only once on synchronous double submit in quick add', async () => {
    const pending = deferred<void>()
    const add = vi.fn(() => pending.promise)
    const refresh = vi.fn(async () => {})

    render(
      <TooltipProvider>
        <BotMemoryList
          file={{ disk: '- Existing fact\n', refresh }}
          edits={{ add, reword: vi.fn(async () => {}), forget: vi.fn(async () => {}) }}
        />
      </TooltipProvider>
    )

    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'New fact' } })

    act(() => {
      fireEvent.keyDown(input, { key: 'Enter' })
      fireEvent.keyDown(input, { key: 'Enter' })
    })

    expect(add).toHaveBeenCalledTimes(1)

    await act(async () => {
      pending.resolve()
      await pending.promise
    })
  })
})

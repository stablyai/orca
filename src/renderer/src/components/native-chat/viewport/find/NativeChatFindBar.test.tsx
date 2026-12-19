// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useRef, useState } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { NativeChatFindResult } from '../../../../../../shared/native-chat/find/native-chat-session-find'
import { NativeChatFindBar } from './NativeChatFindBar'
import { NativeChatHostFindContext, type NativeChatHostFind } from './native-chat-host-find'

const noop = () => {}

function Transcript({
  search,
  settled = false,
  botUnfolded,
  revealRow = noop
}: {
  search: NativeChatHostFind['search']
  settled?: boolean
  botUnfolded?: boolean
  revealRow?: (id: string) => void
}) {
  const [query, setQuery] = useState('preview')
  const rootRef = useRef<HTMLDivElement>(null)
  const barRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  return (
    <NativeChatHostFindContext
      value={{
        search,
        foldSearchVariants: true,
        items:
          botUnfolded === undefined
            ? []
            : [
                {
                  itemId: 'hidden-reply',
                  revision: 1,
                  sequence: 1,
                  observedAt: 1,
                  turnScope: { kind: 'thread' },
                  body: { kind: 'message', role: 'assistant', blocks: [] }
                }
              ],
        liveItems: settled
          ? [
              {
                itemId: 'latest',
                revision: 2,
                sequence: 2,
                observedAt: 2,
                turnScope: { kind: 'thread' },
                body: { kind: 'message', role: 'assistant', state: 'completed', blocks: [] }
              }
            ]
          : [],
        openAt: async () => false,
        returnToLive: () => {}
      }}
    >
      <div ref={rootRef}>
        <NativeChatFindBar
          isVisible
          find={{
            isOpen: true,
            query,
            setQuery,
            rootRef,
            barRef,
            inputRef,
            close: () => {},
            open: undefined,
            onKeyDownCapture: () => {},
            takeOpenFocus: () => false,
            isOpenedHere: () => true,
            revealMatch: () => {},
            revealRow
          }}
        />
        <div data-native-chat-transcript-column="" data-native-chat-bot-find-unfolded={botUnfolded}>
          <div data-native-chat-row-key="preview" data-native-chat-find-entry="preview">
            A preview on screen
          </div>
        </div>
      </div>
    </NativeChatHostFindContext>
  )
}

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it('waits for Bot Chat Find to unfold before revealing a host hit', async () => {
  vi.useFakeTimers()
  const revealRow = vi.fn()
  const search: NativeChatHostFind['search'] = async ({ index }) => ({
    complete: true,
    totalMatches: 1,
    covered: [],
    before: 0,
    match:
      index === undefined
        ? null
        : {
            itemId: 'hidden-reply',
            sequence: 1,
            occurrence: 0,
            index
          }
  })
  const view = render(<Transcript search={search} botUnfolded={false} revealRow={revealRow} />)
  await act(() => vi.advanceTimersByTimeAsync(100))
  fireEvent.click(screen.getByRole('button', { name: 'Next match' }))
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(revealRow).not.toHaveBeenCalled()

  view.rerender(<Transcript search={search} botUnfolded revealRow={revealRow} />)
  await act(() => vi.advanceTimersByTimeAsync(32))
  expect(revealRow).toHaveBeenCalledExactlyOnceWith('hidden-reply', expect.any(Function))
})

it('clears a known count on host failure and ignores the canceled query on recovery', async () => {
  vi.useFakeTimers()
  const pending = Promise.withResolvers<NativeChatFindResult>()
  const search: NativeChatHostFind['search'] = async ({ query, index }) => {
    if (query === 'pending') {
      return pending.promise
    }
    if (index !== undefined || query === 'on screen') {
      throw new Error('Reader offline')
    }
    return { complete: true, totalMatches: 5, match: null, covered: [], before: 0 }
  }
  render(<Transcript search={search} />)
  await act(() => vi.advanceTimersByTimeAsync(100))
  expect(screen.getByText(/\/6$/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Previous match' }))
  await act(() => vi.advanceTimersByTimeAsync(0))
  expect(screen.getByText('Chat search incomplete')).toBeTruthy()
  expect(screen.queryByText(/\/6$/)).toBeNull()

  const input = screen.getByRole('textbox', { name: 'Find in chat' })
  fireEvent.change(input, { target: { value: 'pending' } })
  await act(() => vi.advanceTimersByTimeAsync(100))
  fireEvent.change(input, { target: { value: 'preview' } })
  await act(() => {
    pending.reject(new Error('Canceled request finished late'))
    return vi.advanceTimersByTimeAsync(300)
  })
  expect(screen.queryByText('Chat search incomplete')).toBeNull()
  expect(screen.getByText(/\/6$/)).toBeTruthy()

  fireEvent.change(input, { target: { value: 'on screen' } })
  await act(() => vi.advanceTimersByTimeAsync(100))
  expect(screen.getByText('Chat search incomplete')).toBeTruthy()
  expect(screen.queryByText(/\/1$/)).toBeNull()
})

it.each(['failed', 'incomplete'])(
  'keeps a refreshed count after a %s older step',
  async (outcome) => {
    vi.useFakeTimers()
    const navigation = Promise.withResolvers<NativeChatFindResult>()
    let totalMatches = 5
    const search: NativeChatHostFind['search'] = async ({ index }) =>
      index === undefined
        ? { complete: true, totalMatches, match: null, covered: [], before: 0 }
        : navigation.promise
    const { rerender } = render(<Transcript search={search} />)
    await act(() => vi.advanceTimersByTimeAsync(100))
    expect(screen.getByText(/\/6$/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Previous match' }))

    totalMatches = 7
    rerender(<Transcript search={search} settled />)
    await act(() => vi.advanceTimersByTimeAsync(300))
    expect(screen.getByText(/\/8$/)).toBeTruthy()
    await act(() => {
      if (outcome === 'failed') {
        navigation.reject(new Error('Reader offline'))
      } else {
        navigation.resolve({
          complete: false,
          totalMatches: 0,
          match: null,
          covered: [],
          before: 0
        })
      }
      return vi.advanceTimersByTimeAsync(0)
    })
    expect(screen.queryByText('Chat search incomplete')).toBeNull()
    expect(screen.getByText(/\/8$/)).toBeTruthy()
  }
)

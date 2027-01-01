// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { useNativeChatEndStanding } from './use-native-chat-end-standing'

const PAGE = { pagesHistory: true, inSheet: false }
const STANDING = { stands: true, columnClass: 'mt-auto shrink-0' }

describe('useNativeChatEndStanding', () => {
  it('stands at the end while older history is still loading', () => {
    const { result } = renderHook(
      ({ hasMore }) => useNativeChatEndStanding(hasMore, PAGE),
      { initialProps: { hasMore: true } }
    )
    expect(result.current).toMatchObject(STANDING)
    expect(result.current.outerClass).toContain('flex min-h-full flex-col')
  })

  it('aligns a short page at the top once hasMore turns false', () => {
    const { result, rerender } = renderHook(
      ({ hasMore }) => useNativeChatEndStanding(hasMore, PAGE),
      { initialProps: { hasMore: true } }
    )
    rerender({ hasMore: false })
    expect(result.current.stands).toBe(false)
    expect(result.current.columnClass).toBeUndefined()
    expect(result.current.outerClass).not.toContain('flex min-h-full flex-col')
  })

  it('aligns a chat that opens complete at the top', () => {
    const { result } = renderHook(() => useNativeChatEndStanding(false, PAGE))
    expect(result.current.stands).toBe(false)
    expect(result.current.columnClass).toBeUndefined()
  })

  it('stands again when more history appears and drops back once it is loaded', () => {
    const { result, rerender } = renderHook(
      ({ hasMore }) => useNativeChatEndStanding(hasMore, PAGE),
      { initialProps: { hasMore: false } }
    )
    rerender({ hasMore: true })
    expect(result.current).toMatchObject(STANDING)
    rerender({ hasMore: false })
    expect(result.current.stands).toBe(false)
  })

  it('never stands a sheet or a non-paging subagent view', () => {
    const { result, rerender } = renderHook(
      ({ pagesHistory, inSheet }) => useNativeChatEndStanding(true, { pagesHistory, inSheet }),
      { initialProps: { pagesHistory: true, inSheet: true } }
    )
    expect(result.current.stands).toBe(false)
    rerender({ pagesHistory: false, inSheet: false })
    expect(result.current.stands).toBe(false)
    expect(result.current.outerClass).not.toContain('flex min-h-full flex-col')
  })
})

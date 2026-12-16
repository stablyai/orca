// @vitest-environment happy-dom

import { act, cleanup, render, renderHook } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  formatRailMetric,
  UsageDetailsRail,
  useUsageDetailsRailScrollSpy
} from './UsageDetailsRail'
import type { UsageDetailsAgentSection } from './usage-details-model'

const sections: UsageDetailsAgentSection[] = (['antigravity', 'codex', 'claude'] as const).map(
  (provider) => ({
    provider,
    name: provider,
    balanceLabel: null,
    accounts: [],
    pools: [],
    anyLoading: false,
    tightestRemaining: 50,
    oldestUpdatedAt: null
  })
)

function mountScrollSpy() {
  const { result } = renderHook(() => useUsageDetailsRailScrollSpy(sections))
  const container = document.createElement('div')
  Object.defineProperties(container, {
    clientHeight: { value: 500 },
    scrollHeight: { value: 1270 }
  })
  vi.spyOn(container, 'scrollTo').mockImplementation(() => {})
  result.current.scrollContainerRef.current = container
  sections.forEach(({ provider }, index) => {
    const section = document.createElement('section')
    const top = [12, 430, 955][index]
    vi.spyOn(section, 'getBoundingClientRect').mockImplementation(
      () => new DOMRect(0, top - container.scrollTop)
    )
    result.current.setSectionRef(provider, section)
  })
  function scroll(top: number): void {
    container.scrollTop = top
    act(() => result.current.handleBodyScroll())
  }
  return { result, scroll }
}

afterEach(cleanup)

describe('UsageDetailsRail helpers', () => {
  it('formats tightest remaining %, used %, urgent threshold, prepaid balance, and missing readings', () => {
    expect(formatRailMetric({ balanceLabel: null, tightestRemaining: 10 }, 'remaining')).toEqual({
      text: '10%',
      urgent: true
    })
    expect(formatRailMetric({ balanceLabel: null, tightestRemaining: 10 }, 'used')).toEqual({
      text: '90%',
      urgent: true
    })
    expect(formatRailMetric({ balanceLabel: null, tightestRemaining: 10.33 }, 'remaining')).toEqual(
      {
        text: '10%',
        urgent: true
      }
    )
    expect(formatRailMetric({ balanceLabel: null, tightestRemaining: 33.4 }, 'remaining')).toEqual({
      text: '33%',
      urgent: false
    })
    expect(
      formatRailMetric({ balanceLabel: '$42.10', tightestRemaining: 1001 }, 'remaining')
    ).toEqual({ text: '$', urgent: false })
    expect(formatRailMetric({ balanceLabel: null, tightestRemaining: 1000 }, 'remaining')).toEqual({
      text: '—',
      urgent: false
    })
  })

  it('picks the first section, the section crossing the 30% line, and the last section at the end', () => {
    const { result, scroll } = mountScrollSpy()
    expect(result.current.activeProvider).toBe('antigravity')
    scroll(279)
    expect(result.current.activeProvider).toBe('antigravity')
    scroll(280)
    expect(result.current.activeProvider).toBe('codex')
    scroll(769)
    expect(result.current.activeProvider).toBe('claude')
    scroll(0)
    expect(result.current.activeProvider).toBe('antigravity')
  })

  it('selects the clicked section immediately and holds it until smooth scrolling ends', () => {
    const { result, scroll } = mountScrollSpy()
    act(() => result.current.handleRailSelect('claude'))
    expect(result.current.activeProvider).toBe('claude')
    scroll(280)
    expect(result.current.activeProvider).toBe('claude')
    scroll(650)
    expect(result.current.activeProvider).toBe('claude')
    scroll(770)
    act(() => result.current.handleBodyScrollEnd())
    expect(result.current.activeProvider).toBe('claude')
    scroll(280)
    expect(result.current.activeProvider).toBe('codex')
  })

  it('renders a rounded selection fill without a left indicator', () => {
    const { container, getByRole } = render(
      createElement(UsageDetailsRail, {
        sections,
        display: 'remaining',
        activeProvider: 'codex',
        onSelect: () => {}
      })
    )
    const selected = getByRole('button', { name: 'codex', current: 'location' })
    expect(selected.classList.contains('rounded-[8px]')).toBe(true)
    expect(selected.classList.contains('bg-foreground/14')).toBe(true)
    expect(container.querySelector('[data-usage-rail-indicator]')).toBeNull()
    for (const element of container.querySelectorAll('[class]')) {
      expect(element.getAttribute('class')).not.toMatch(
        /(?:^|[\s:])border-l(?:-|\s|$)|(?:^|\s)(?:before|after):/
      )
    }
  })
})

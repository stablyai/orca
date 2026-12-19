// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { GitHubWorkItem } from '../../../../../../shared/github/work-items/work-item-types'
import { TooltipProvider } from '@/components/ui/tooltip'
import { PRChecksCell } from './ChecksCell'

// #65821: one shared observer; unloaded rows are not re-observed as checks stream in or rows clone.
class FakeIntersectionObserver {
  static created = 0
  static observeCalls = 0
  static instances = new Set<FakeIntersectionObserver>()

  readonly observed = new Set<Element>()
  readonly callback: IntersectionObserverCallback

  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback
    FakeIntersectionObserver.created += 1
    FakeIntersectionObserver.instances.add(this)
  }

  observe(element: Element): void {
    FakeIntersectionObserver.observeCalls += 1
    this.observed.add(element)
  }

  unobserve(element: Element): void {
    this.observed.delete(element)
  }

  disconnect(): void {
    this.observed.clear()
    FakeIntersectionObserver.instances.delete(this)
  }

  trigger(elements: Element[]): void {
    const entries = elements
      .filter((target) => this.observed.has(target))
      .map(
        (target) =>
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ChecksCell reads only target and isIntersecting.
          ({ target, isIntersecting: true }) as IntersectionObserverEntry
      )
    if (entries.length > 0) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: callback only receives the observer reference back.
      this.callback(entries, this as unknown as IntersectionObserver)
    }
  }
}

function makePR(number: number, overrides: Partial<GitHubWorkItem> = {}): GitHubWorkItem {
  return {
    id: `pr-${number}`,
    type: 'pr',
    number,
    title: `PR ${number}`,
    state: 'open',
    url: `https://github.com/acme/widgets/pull/${number}`,
    labels: [],
    updatedAt: '2026-12-12T00:00:00Z',
    author: 'octo',
    repoId: 'repo-1',
    headSha: `sha-${number}`,
    ...overrides
  }
}

const originalIntersectionObserver = globalThis.IntersectionObserver

afterEach(() => {
  cleanup()
  FakeIntersectionObserver.created = 0
  FakeIntersectionObserver.observeCalls = 0
  FakeIntersectionObserver.instances.clear()
  globalThis.IntersectionObserver = originalIntersectionObserver
})

it('shares one IntersectionObserver across PR rows and avoids re-observing siblings as checks stream in', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements the observer surface ChecksCell uses.
  globalThis.IntersectionObserver =
    FakeIntersectionObserver as unknown as typeof IntersectionObserver

  const onLoadChecks = vi.fn<(item: GitHubWorkItem) => void>()
  const onOpen = vi.fn()
  const items = Array.from({ length: 10 }, (_, index) => makePR(index + 1))

  const renderRows = (rows: GitHubWorkItem[]) => (
    <TooltipProvider>
      {rows.map((item) => (
        <PRChecksCell key={item.id} item={item} onOpen={onOpen} onLoadChecks={onLoadChecks} />
      ))}
    </TooltipProvider>
  )

  const view = render(renderRows(items))
  expect(FakeIntersectionObserver.created).toBe(1)
  expect(FakeIntersectionObserver.observeCalls).toBe(10)
  expect(FakeIntersectionObserver.instances.size).toBe(1)

  const observer = [...FakeIntersectionObserver.instances][0]
  const buttons = view.container.querySelectorAll('button')

  // Simulate the first 5 PRs becoming visible and streaming in checks one-by-one while cloning sibling rows.
  for (let index = 0; index < 5; index += 1) {
    act(() => {
      observer.trigger([buttons[index]])
    })
    items[index] = {
      ...items[index],
      checksSummary: { state: 'success', total: 1, passed: 1, failed: 0, pending: 0, neutral: 0 }
    }
    view.rerender(renderRows(items.map((row) => ({ ...row }))))
  }

  expect(onLoadChecks).toHaveBeenCalledTimes(5)
  expect(FakeIntersectionObserver.created).toBe(1)
  expect(FakeIntersectionObserver.observeCalls).toBe(10)

  // A new headSha on an unloaded PR re-observes only that row and delivers the updated item.
  const updatedPr6 = { ...items[5], headSha: 'sha-6-v2' }
  items[5] = updatedPr6
  view.rerender(renderRows(items.map((row) => ({ ...row }))))
  expect(FakeIntersectionObserver.created).toBe(1)
  expect(FakeIntersectionObserver.observeCalls).toBe(11)

  act(() => {
    observer.trigger([buttons[5]])
  })
  expect(onLoadChecks).toHaveBeenCalledTimes(6)
  expect(onLoadChecks).toHaveBeenLastCalledWith(updatedPr6)

  // Unmounting disconnects the shared observer once no cells remain observed.
  view.unmount()
  expect(FakeIntersectionObserver.instances.size).toBe(0)
})

// @vitest-environment happy-dom

import { cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { DropdownMenu, DropdownMenuContent } from '@/components/ui/dropdown-menu'
import type { BrowserSessionProfile } from '../../../../../../shared/browser/workspaces/browser-workspace-types'
import { BrowserToolbarProfileSub } from './browser-toolbar-profile-sub'

const noop = (): void => {}

const PROFILES: BrowserSessionProfile[] = [
  {
    id: 'default',
    scope: 'default',
    partition: 'persist:orca-browser',
    label: 'Default',
    source: null
  },
  {
    id: 'long',
    scope: 'isolated',
    partition: 'persist:orca-browser-long',
    label: 'Work — Engineering Staging Account 2026-long',
    source: null
  }
]

afterEach(() => {
  cleanup()
})

function renderProfileTrigger(
  effectiveProfileId: string,
  allProfiles: BrowserSessionProfile[] = PROFILES
): HTMLElement {
  render(
    <DropdownMenu open>
      <DropdownMenuContent>
        <BrowserToolbarProfileSub
          browserPageId="page-1"
          allProfiles={allProfiles}
          effectiveProfileId={effectiveProfileId}
          pageRoute={{ kind: 'local' }}
          canRefreshFromChrome={false}
          onSwitchProfile={noop}
          onNewProfile={noop}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  )
  const trigger = document.querySelector<HTMLElement>('[data-slot="dropdown-menu-sub-trigger"]')
  if (!trigger) {
    throw new Error('Expected Profile submenu trigger to render')
  }
  return trigger
}

it('right-aligns the active profile name beside the trailing chevron without competing ml-auto', () => {
  const trigger = renderProfileTrigger('default')
  const spans = trigger.querySelectorAll('span')
  expect(spans).toHaveLength(2)

  const [labelSpan, valueSpan] = spans
  expect(labelSpan.textContent).toBe('Profile')
  expect(labelSpan.classList.contains('shrink-0')).toBe(true)

  expect(valueSpan.textContent).toBe('Default')
  expect(valueSpan.classList.contains('ml-auto')).toBe(false)
  expect(valueSpan.classList.contains('flex-1')).toBe(true)
  expect(valueSpan.classList.contains('min-w-0')).toBe(true)
  expect(valueSpan.classList.contains('truncate')).toBe(true)
  expect(valueSpan.classList.contains('text-end')).toBe(true)
})

it('preserves truncation and Default fallback across long and empty profile lists', () => {
  const longTrigger = renderProfileTrigger('long')
  const [, longValue] = longTrigger.querySelectorAll('span')
  expect(longValue.textContent).toBe('Work — Engineering Staging Account 2026-long')
  expect(longValue.classList.contains('truncate')).toBe(true)

  cleanup()
  const emptyTrigger = renderProfileTrigger('default', [])
  const [, fallbackValue] = emptyTrigger.querySelectorAll('span')
  expect(fallbackValue.textContent).toBe('Default')
})

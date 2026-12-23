// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import type { ThreadReadFilter } from '../../../../../shared/agent-status/presentation/agents-view-thread-filters'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import { useActivityInboxView } from './use-activity-inbox-view'

vi.mock('@/store/use-app-store-keys', () => ({ useAppStoreKey: () => 'all' }))
vi.mock('@/store/actions', () => ({ appStoreActions: {} }))
vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, fallback: string) => fallback
}))

function item(key: string, at: number, read: boolean): ActivityInboxEntry {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ordering and filtering read only these fields.
  return { kind: 'item', key, at, read } as unknown as ActivityInboxEntry
}

describe('useActivityInboxView', () => {
  it('lists newest first with Unreads off, and unread above read with it on', () => {
    // A bot item stays listed under Unreads read or not, so both rows show in both modes.
    const entries = [item('unread-old', 10, false), item('read-new', 20, true)]
    const { result, rerender } = renderHook(
      ({ readFilter }: { readFilter: ThreadReadFilter }) =>
        useActivityInboxView({
          entries,
          readFilter,
          setReadFilter: vi.fn(),
          showAllChats: false,
          setOpened: vi.fn()
        }),
      { initialProps: { readFilter: 'all' } }
    )
    const shown = (): string[] => result.current.shownEntries.map((entry) => entry.key)
    expect(shown()).toEqual(['read-new', 'unread-old'])
    rerender({ readFilter: 'unread' })
    expect(shown()).toEqual(['unread-old', 'read-new'])
  })
})

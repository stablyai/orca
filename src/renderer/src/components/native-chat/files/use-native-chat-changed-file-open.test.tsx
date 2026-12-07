// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { NativeChatFileOpenContext } from '../links/actions/native-chat-link-click-context'
import type { NativeChatFileOpener } from '../links/actions/use-native-chat-file-link-click'
import { useNativeChatChangedFileOpen } from './use-native-chat-changed-file-open'

const pagePredicate = vi.hoisted(() => vi.fn((_worktreeId: string | null) => () => true))
vi.mock('@/lib/browser/documents/file-preview', () => ({
  useWorkspaceFileBrowserActionPredicate: pagePredicate
}))
vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, fallback: string) => fallback
}))

afterEach(() => {
  cleanup()
  pagePredicate.mockClear()
})

const opener: NativeChatFileOpener = {
  worktreeId: 'wt',
  worktreePath: '/repo',
  resolvePath: () => '/repo/index.html',
  destinationFor: () => 'orca-browser',
  open: () => {}
}

function renderChangedFile(exists: boolean) {
  return renderHook(() => useNativeChatChangedFileOpen('index.html', exists), {
    wrapper: ({ children }) => (
      <NativeChatFileOpenContext.Provider value={opener}>
        {children}
      </NativeChatFileOpenContext.Provider>
    )
  })
}

it('leaves a deleted HTML file out of the page-capability subscription', () => {
  const { result } = renderChangedFile(false)
  expect(result.current).toBeNull()
  expect(pagePredicate).toHaveBeenCalledWith(null)
  expect(pagePredicate).not.toHaveBeenCalledWith('wt')
})

it('still subscribes for an HTML file that exists', () => {
  const { result } = renderChangedFile(true)
  expect(pagePredicate).toHaveBeenCalledWith('wt')
  expect(result.current?.label).toBeTruthy()
})

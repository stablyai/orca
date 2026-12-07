// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { changedFileOpenLabel } from '@/lib/files/open/changed-file-view'
import type * as FilePreview from '@/lib/browser/documents/file-preview'
import { useAppStore } from '@/store/index'
import { SourceControlEntryContextMenu } from './entry-context-menu'

const canShowPage = vi.hoisted(() => vi.fn(() => true))
vi.mock('@/lib/browser/documents/file-preview', async (importOriginal) => ({
  ...(await importOriginal<typeof FilePreview>()),
  canShowWorkspaceFileBrowserAction: canShowPage
}))
vi.mock('@/i18n/use-translate', () => ({
  useTranslate: () => (_key: string, fallback: string) => fallback
}))

afterEach(cleanup)

it('asks whether an HTML file opens as a page only once its menu opens', () => {
  render(
    <SourceControlEntryContextMenu
      currentWorktreeId="wt"
      absolutePath="/repo/index.html"
      relativePath="index.html"
      hasWorkingTreeFile
      onView={() => {}}
      onRevealInExplorer={() => {}}
    >
      <div>index.html</div>
    </SourceControlEntryContextMenu>
  )
  // An unrelated store update, as a running agent makes many times a second.
  act(() => useAppStore.setState({}))
  expect(canShowPage).not.toHaveBeenCalled()
  fireEvent.contextMenu(screen.getByText('index.html'))
  expect(canShowPage).toHaveBeenCalledWith(expect.anything(), 'wt', '/repo/index.html')
  const label = changedFileOpenLabel('orca-browser', (_key, fallback) => fallback)
  expect(screen.getByRole('menuitem', { name: label })).toBeTruthy()
})

// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { PRFilesDiffToolbar } from './toolbar'

vi.mock('@/store/index', () => ({
  useAppStore: (selector: (state: { settings: object }) => unknown) =>
    selector({ settings: { diffShowWhitespace: true, diffWordWrap: false } })
}))
vi.mock('@/store/actions', () => ({
  appStoreActions: { updateSettings: vi.fn() }
}))

afterEach(cleanup)

it('names the diff layout switcher for screen readers', () => {
  render(
    <TooltipProvider>
      <PRFilesDiffToolbar
        files={[]}
        fileTreeCollapsed={false}
        allSectionsCollapsed={false}
        sideBySide={false}
        onFileTreeCollapsedChange={() => undefined}
        treeToggleUserInitiatedRef={{ current: false }}
        onToggleAllCollapsed={() => undefined}
        onSideBySideChange={() => undefined}
      />
    </TooltipProvider>
  )
  expect(screen.getByRole('radiogroup', { name: 'Diff options' })).toBeTruthy()
})

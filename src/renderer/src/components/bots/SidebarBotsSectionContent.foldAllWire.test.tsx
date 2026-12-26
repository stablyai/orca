// @vitest-environment happy-dom
// Wiring guard: the Bots header's 全部展开 / 全部收起 must reach the real list state, not a no-op
// fallback. Renders the whole SidebarBotsSectionContent (not the header alone) with three folders
// (one folded), clicks each button and asserts the shared layout's folded flags and the rows'
// aria-expanded actually change. If SidebarBotsSectionContent stops passing `foldAllFolders` down
// to BotSidebarSectionHeader, both buttons fall into `() => {}` and this test goes red.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTestBot } from '../../../../shared/bots/core/bot.test-fixture'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { SidebarBotsSectionContent } from './sidebar/SidebarBotsSectionContent'
import { BOT_FOLDER_KEY, notifyBotFolders } from './folders/bot-folder-preference'
import { botSidebarEntryKey } from './hosts/bot-sidebar-entry-keys'
import type { BotFolder } from './folders/bot-sidebar-folders'

/** Folded flags as persisted in the shared layout (what saveFolders writes for the main window). */
function storedFolds(): Record<string, boolean> {
  const raw = localStorage.getItem(BOT_FOLDER_KEY)
  if (!raw) {
    return {}
  }
  const layout = JSON.parse(raw) as { folders: { id: string; folded: boolean }[] }
  return Object.fromEntries(layout.folders.map((f) => [f.id, f.folded === true]))
}

/** aria-expanded on a folder row's name button (what the row draws from folder.folded). */
function rowExpanded(name: string): string | null {
  const button = [...document.querySelectorAll('button')].find((b) => b.textContent === name)
  return button ? button.getAttribute('aria-expanded') : null
}

const BOTS = [
  makeTestBot({ id: 'b1', name: 'b1', folderWorkspaceId: 'fw-b1', sidebarOrder: 0 }),
  makeTestBot({ id: 'b2', name: 'b2', folderWorkspaceId: 'fw-b2', sidebarOrder: 1 }),
  makeTestBot({ id: 'b3', name: 'b3', folderWorkspaceId: 'fw-b3', sidebarOrder: 2 })
]
const keyOf = (id: string) => botSidebarEntryKey(BOTS.find((b) => b.id === id)!)
const folder = (id: string, name: string, folded: boolean, ids: string[]): BotFolder => ({
  id,
  name,
  icon: 'Layers',
  folded,
  keys: ids.map(keyOf)
})

function mountSection(): void {
  publishBots(BOTS, { threadReplies: false, webhooks: undefined })
  useAppStore.setState({
    folderWorkspaces: BOTS.map((b) =>
      makeFolderWorkspace({
        id: b.folderWorkspaceId,
        projectGroupId: 'bots',
        name: b.name,
        folderPath: `/home/me/.orca/bots/${b.id}`
      })
    ) as never
  })
  localStorage.setItem(
    BOT_FOLDER_KEY,
    JSON.stringify({
      folders: [
        folder('fa', 'Alpha', false, ['b1']),
        folder('fb', 'Beta', true, ['b2']),
        folder('fc', 'Gamma', false, ['b3'])
      ],
      loose: []
    })
  )
  notifyBotFolders()
  vi.stubGlobal('navigator', { locks: { request: async (_: string, run: () => boolean) => run() } })
  vi.stubGlobal('api', { ui: { set: async () => {} } })
  render(
    <ConfirmationDialogProvider>
      <TooltipProvider>
        <SidebarBotsSectionContent onOpenBot={() => {}} />
      </TooltipProvider>
    </ConfirmationDialogProvider>
  )
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('SidebarBotsSectionContent → BotSidebarSectionHeader fold-all wiring', () => {
  it('clicking 全部收起 folds every rendered folder, then 全部展开 opens every rendered folder', async () => {
    mountSection()
    const collapse = await screen.findByRole('button', { name: 'Collapse all folders' })
    const expand = screen.getByRole('button', { name: 'Expand all folders' })
    expect(storedFolds(), 'initial layout').toEqual({ fa: false, fb: true, fc: false })
    expect([rowExpanded('Alpha'), rowExpanded('Beta'), rowExpanded('Gamma')]).toEqual(['true', 'false', 'true'])

    // 全部收起 → every folder folded in the shared layout and in the rows.
    await act(async () => {
      fireEvent.click(collapse)
    })
    await vi.waitFor(() => {
      expect(storedFolds(), 'after 全部收起: shared layout').toEqual({ fa: true, fb: true, fc: true })
    })
    expect([rowExpanded('Alpha'), rowExpanded('Beta'), rowExpanded('Gamma')], 'rows after 全部收起').toEqual([
      'false',
      'false',
      'false'
    ])

    // 全部展开 → every folder open again.
    await act(async () => {
      fireEvent.click(expand)
    })
    await vi.waitFor(() => {
      expect(storedFolds(), 'after 全部展开: shared layout').toEqual({ fa: false, fb: false, fc: false })
    })
    expect([rowExpanded('Alpha'), rowExpanded('Beta'), rowExpanded('Gamma')], 'rows after 全部展开').toEqual([
      'true',
      'true',
      'true'
    ])
  })

  it('counter-case: the buttons exist and are enabled before any click (always shown, not gated)', () => {
    mountSection()
    const collapse = screen.getByRole('button', { name: 'Collapse all folders' })
    const expand = screen.getByRole('button', { name: 'Expand all folders' })
    expect(collapse.hasAttribute('disabled')).toBe(false)
    expect(expand.hasAttribute('disabled')).toBe(false)
    expect(collapse.getAttribute('aria-pressed')).toBeNull()
    expect(expand.getAttribute('aria-pressed')).toBeNull()
  })
})

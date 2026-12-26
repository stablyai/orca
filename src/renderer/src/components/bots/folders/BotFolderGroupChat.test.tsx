// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { stampBotHost } from '@/lib/bot-catalog-snapshot'
import { botRefKey } from '@/lib/bot-hosts'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTestBot } from '../../../../../shared/bots/core/bot.test-fixture'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { BotFolderProvider } from './BotFolderProvider'
import { BotFolderRow } from './BotFolderRow'
import { BotGroupMembersDialog } from '../groups/BotGroupMembersDialog'
import { botSidebarEntryKey } from '../hosts/bot-sidebar-entry-keys'
import type { BotFolder } from './bot-sidebar-folders'
import type { BotSidebarSelectionEntry } from '../sidebar/ordering/use-bot-sidebar-selection'
import type { useBotSidebarList } from '../sidebar/use-bot-sidebar-list'

afterEach(cleanup)

function makeBot(id: string, name: string) {
  return stampBotHost(
    LOCAL_EXECUTION_HOST_ID,
    makeTestBot({ id, name, folder: id, chatSessionId: `chat-${id}` })
  )
}

function makeEntry(bot: ReturnType<typeof makeBot>): BotSidebarSelectionEntry {
  return {
    id: botSidebarEntryKey(bot),
    kind: 'bot',
    bot,
    home: makeFolderWorkspace({ id: `home-${bot.id}` })
  }
}

function makeList(folder: BotFolder): ReturnType<typeof useBotSidebarList> {
  const layout = { folders: [folder], loose: [] }
  return {
    sharedLayout: layout,
    layout,
    manual: false,
    grouped: undefined,
    rows: [],
    pinned: null,
    canPin: false
  } as unknown as ReturnType<typeof useBotSidebarList>
}

describe('BotFolder open group chat', () => {
  it('passes a collapsed folder’s eligible bots and name to onOpenGroupChat', () => {
    const a = makeBot('alpha', 'Alpha')
    const b = makeBot('beta', 'Beta')
    const folder: BotFolder = {
      id: 'code',
      name: 'Code',
      icon: 'Code',
      folded: true,
      keys: [botSidebarEntryKey(a), 'local/existing-group', botSidebarEntryKey(b)]
    }
    const entries = [makeEntry(a), makeEntry(b)]
    const onOpenGroupChat = vi.fn()
    const listRef = { current: null }

    render(
      <TooltipProvider>
        <BotFolderProvider
          enabled
          list={makeList(folder)}
          order={entries.map((entry) => entry.id)}
          savedEntries={entries}
          selectionForEntry={() => ({
            isMultiSelected: false,
            isBatchSelection: false,
            selectedKeys: [],
            onSelectionGesture: () => false,
            onContextMenuSelect: vi.fn(),
            onClearSelection: vi.fn()
          })}
          listRef={listRef}
          endForReveal={vi.fn()}
          bots={[a, b]}
          onOpenGroupChat={onOpenGroupChat}
        >
          <BotFolderRow
            row={{ kind: 'folder', id: `folder:${folder.id}`, folder, members: entries }}
            permissions={new Map()}
            onReview={vi.fn()}
            dragging={false}
            filtered={false}
          />
        </BotFolderProvider>
      </TooltipProvider>
    )

    const optionsButton = screen.getByRole('button', { name: 'Options for Code' })
    fireEvent.pointerDown(optionsButton, { button: 0 })
    fireEvent.click(optionsButton)

    const item = screen.getByRole('menuitem', { name: 'Open group chat' })
    expect(item.getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(item)

    expect(onOpenGroupChat).toHaveBeenCalledExactlyOnceWith({
      name: 'Code',
      selected: [botRefKey(a), botRefKey(b)]
    })
  })

  it('disables Open group chat with a reason when a folder has no bots', () => {
    const a = makeBot('alpha', 'Alpha')
    const b = makeBot('beta', 'Beta')
    const emptyFolder: BotFolder = {
      id: 'empty',
      name: 'Empty',
      icon: 'Layers',
      folded: true,
      keys: []
    }
    const entries = [makeEntry(a), makeEntry(b)]
    const listRef = { current: null }

    render(
      <TooltipProvider>
        <BotFolderProvider
          enabled
          list={makeList(emptyFolder)}
          order={entries.map((entry) => entry.id)}
          savedEntries={entries}
          selectionForEntry={() => ({
            isMultiSelected: false,
            isBatchSelection: false,
            selectedKeys: [],
            onSelectionGesture: () => false,
            onContextMenuSelect: vi.fn(),
            onClearSelection: vi.fn()
          })}
          listRef={listRef}
          endForReveal={vi.fn()}
          bots={[a, b]}
          onOpenGroupChat={vi.fn()}
        >
          <BotFolderRow
            row={{
              kind: 'folder',
              id: `folder:${emptyFolder.id}`,
              folder: emptyFolder,
              members: []
            }}
            permissions={new Map()}
            onReview={vi.fn()}
            dragging={false}
            filtered={false}
          />
        </BotFolderProvider>
      </TooltipProvider>
    )

    const optionsButton = screen.getByRole('button', { name: 'Options for Empty' })
    fireEvent.pointerDown(optionsButton, { button: 0 })
    fireEvent.click(optionsButton)

    const item = screen.getByRole('menuitem', {
      name: 'Open group chat. This folder has no bots yet.'
    })
    expect(item.getAttribute('aria-disabled')).toBe('true')
  })

  it('prefills BotGroupMembersDialog name and members from a folder draft', () => {
    const a = makeBot('alpha', 'Alpha')
    const b = makeBot('beta', 'Beta')

    render(
      <ConfirmationDialogProvider>
        <BotGroupMembersDialog
          availableBots={[a, b]}
          initial={{ name: 'Code', selected: [botRefKey(a), botRefKey(b)] }}
          onClose={vi.fn()}
        />
      </ConfirmationDialogProvider>
    )

    const nameInput = screen.getByLabelText('Name')
    expect(nameInput instanceof HTMLInputElement ? nameInput.value : null).toBe('Code')
    expect(screen.getByRole('button', { name: 'Create' }).hasAttribute('disabled')).toBe(false)
  })
})

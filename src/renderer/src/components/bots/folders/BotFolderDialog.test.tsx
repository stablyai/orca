// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useLayoutEffect, useState } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTestBot } from '../../../../../shared/bots/bot.test-fixture'
import { BotFolderDialog } from './BotFolderDialog'
import type { FolderAction } from './BotFolderMenu'
import { BOT_FOLDER_KEY, notifyBotFolders } from './bot-folder-preference'
import { useBotFolders } from './bot-folder-storage'
import type { BotFolder, FolderLayout } from './bot-sidebar-folders'
import type { BotSidebarSelectionEntry } from '../sidebar/ordering/use-bot-sidebar-selection'

vi.mock('@/lib/bot-catalog', () => ({ useBots: () => [] }))

function makeFolder(overrides: Partial<BotFolder> & { id: string; name: string }): BotFolder {
  return {
    icon: 'Layers',
    folded: false,
    keys: [],
    ...overrides
  }
}

function makeBotEntry(id: string, name: string): BotSidebarSelectionEntry {
  return {
    id,
    kind: 'bot',
    bot: makeTestBot({ id, name }),
    home: makeFolderWorkspace({ id: `home-${id}` })
  }
}

function writeLayout(layout: FolderLayout, notify = false): void {
  localStorage.setItem(BOT_FOLDER_KEY, JSON.stringify(layout))
  if (notify) {
    notifyBotFolders()
  }
}

function installDeferredLock() {
  let pending: (() => void) | null = null
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request: (_name: string, callback: () => boolean) => {
        const result = callback()
        return new Promise<boolean>((resolve) => {
          pending = () => {
            pending = null
            resolve(result)
          }
        })
      }
    }
  })
  return {
    release: async () => {
      await act(async () => {
        pending?.()
        await Promise.resolve()
      })
    }
  }
}

const originalLocks = Object.getOwnPropertyDescriptor(navigator, 'locks')

beforeEach(() => {
  localStorage.clear()
  notifyBotFolders()
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  notifyBotFolders()
  if (originalLocks) {
    Object.defineProperty(navigator, 'locks', originalLocks)
  } else {
    Reflect.deleteProperty(navigator, 'locks')
  }
})

const NO_ENTRIES: readonly BotSidebarSelectionEntry[] = []

function LiveFolderDialog({
  action,
  entries = NO_ENTRIES,
  closeOnSave = true,
  onLayout,
  onSaved
}: {
  action: FolderAction
  entries?: readonly BotSidebarSelectionEntry[]
  closeOnSave?: boolean
  onLayout?: (layout: FolderLayout) => void
  onSaved?: (id: string | null) => void
}) {
  const layout = useBotFolders(true)
  useLayoutEffect(() => {
    onLayout?.(layout)
  }, [layout, onLayout])
  const [open, setOpen] = useState(true)
  if (!open) {
    return null
  }
  return (
    <BotFolderDialog
      action={action}
      layout={layout}
      entries={entries}
      order={entries.map(({ id }) => id)}
      onClose={() => setOpen(false)}
      onSaved={(id) => {
        onSaved?.(id)
        if (closeOnSave) {
          setOpen(false)
        }
      }}
    />
  )
}

it('blocks duplicate and reserved create names and avoids a duplicate flash when saving a valid folder', async () => {
  const lock = installDeferredLock()
  const engineering = makeFolder({ id: 'f-eng', name: 'Engineering' })
  writeLayout({ folders: [engineering], loose: [] }, true)
  let latestLayout: FolderLayout = { folders: [], loose: [] }
  const onSaved = vi.fn()

  render(
    <LiveFolderDialog
      action={{ kind: 'new', keys: [] }}
      closeOnSave={false}
      onLayout={(layout) => {
        latestLayout = layout
      }}
      onSaved={onSaved}
    />
  )

  const input = screen.getByRole('textbox', { name: 'Folder name' })
  const createButton = screen.getByRole('button', { name: 'Create folder' })

  fireEvent.change(input, { target: { value: '  engineering  ' } })
  expect(screen.getByRole('alert').textContent).toBe('This name is already in use.')
  expect(input.getAttribute('aria-invalid')).toBe('true')
  expect(createButton.hasAttribute('disabled')).toBe(true)

  fireEvent.change(input, { target: { value: 'No folder' } })
  expect(screen.getByRole('alert').textContent).toBe('This name is already in use.')
  expect(input.getAttribute('aria-invalid')).toBe('true')
  expect(createButton.hasAttribute('disabled')).toBe(true)

  fireEvent.change(input, { target: { value: 'Release' } })
  expect(screen.queryByRole('alert')).toBeNull()
  expect(input.getAttribute('aria-invalid')).toBe('false')
  expect(createButton.hasAttribute('disabled')).toBe(false)

  fireEvent.click(createButton)

  // Storage published synchronously before the lock promise resolves, updating live layout.
  expect(latestLayout.folders.map((folder) => folder.name)).toEqual(['Release', 'Engineering'])
  expect(screen.queryByRole('alert')).toBeNull()
  expect(input.getAttribute('aria-invalid')).toBe('false')
  expect(onSaved).not.toHaveBeenCalled()

  await lock.release()

  expect(onSaved).toHaveBeenCalledTimes(1)
  expect(onSaved).toHaveBeenCalledWith(latestLayout.folders[0]?.id)
  // Even before parent unmount, savingLayout stays frozen so no late duplicate flash occurs.
  expect(screen.queryByRole('alert')).toBeNull()
  expect(input.getAttribute('aria-invalid')).toBe('false')
})

it('keeps eligible rows and Move (N) count stable while moving all eligible entries', async () => {
  const lock = installDeferredLock()
  const folder = makeFolder({ id: 'f-1', name: 'Growth' })
  writeLayout({ folders: [folder], loose: [] }, true)
  const entries = [makeBotEntry('bot-1', 'Release captain'), makeBotEntry('bot-2', 'Inbox triage')]
  let latestLayout: FolderLayout = { folders: [], loose: [] }
  const onSaved = vi.fn()

  render(
    <LiveFolderDialog
      action={{ kind: 'add', folder }}
      entries={entries}
      onLayout={(layout) => {
        latestLayout = layout
      }}
      onSaved={onSaved}
    />
  )

  for (const checkbox of screen.getAllByRole('checkbox')) {
    fireEvent.click(checkbox)
  }
  const moveButton = screen.getByRole('button', { name: 'Move (2)' })
  fireEvent.click(moveButton)

  expect(latestLayout.folders[0]?.keys).toEqual(['bot-1', 'bot-2'])
  expect(screen.queryByText('No other bots or group chats available.')).toBeNull()
  expect(moveButton.textContent).toBe('Move (2)')
  expect(onSaved).not.toHaveBeenCalled()

  await lock.release()

  expect(onSaved).toHaveBeenCalledWith('f-1')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

it('blocks duplicate and reserved rename names and restores conflict errors after a failed rename save', async () => {
  const lock = installDeferredLock()
  const engineering = makeFolder({ id: 'f-eng', name: 'Engineering' })
  const design = makeFolder({ id: 'f-des', name: 'Design' })
  writeLayout({ folders: [engineering, design], loose: [] }, true)
  const onSaved = vi.fn()

  render(<LiveFolderDialog action={{ kind: 'rename', folder: engineering }} onSaved={onSaved} />)
  const renameInput = screen.getByRole('textbox', { name: 'Folder name' })
  const saveButton = screen.getByRole('button', { name: 'Save' })
  const cancelButton = screen.getByRole('button', { name: 'Cancel' })

  expect(screen.queryByRole('alert')).toBeNull()
  expect(renameInput.getAttribute('aria-invalid')).toBe('false')

  fireEvent.change(renameInput, { target: { value: 'design' } })
  expect(screen.getByRole('alert').textContent).toBe('This name is already in use.')
  expect(renameInput.getAttribute('aria-invalid')).toBe('true')
  expect(saveButton.hasAttribute('disabled')).toBe(true)

  fireEvent.change(renameInput, { target: { value: 'no folder' } })
  expect(screen.getByRole('alert').textContent).toBe('This name is already in use.')
  expect(renameInput.getAttribute('aria-invalid')).toBe('true')
  expect(saveButton.hasAttribute('disabled')).toBe(true)

  fireEvent.change(renameInput, { target: { value: 'Platform' } })
  expect(screen.queryByRole('alert')).toBeNull()
  expect(renameInput.getAttribute('aria-invalid')).toBe('false')
  expect(saveButton.hasAttribute('disabled')).toBe(false)

  // Another window creates a folder with the target name before locked validation runs.
  writeLayout(
    {
      folders: [engineering, design, makeFolder({ id: 'f-other', name: 'Platform' })],
      loose: []
    },
    false
  )

  fireEvent.click(saveButton)
  act(() => {
    notifyBotFolders()
  })

  // Frozen snapshot prevents early duplicate warnings while the lock is still pending.
  expect(cancelButton.hasAttribute('disabled')).toBe(true)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(renameInput.getAttribute('aria-invalid')).toBe('false')
  expect(onSaved).not.toHaveBeenCalled()

  await lock.release()

  expect(onSaved).not.toHaveBeenCalled()
  expect(cancelButton.hasAttribute('disabled')).toBe(false)
  expect(saveButton.hasAttribute('disabled')).toBe(true)
  expect(renameInput.getAttribute('aria-invalid')).toBe('true')
  expect(screen.getAllByRole('alert').map((el) => el.textContent)).toEqual([
    'This name is already in use.',
    'Could not apply the change. Reopen the folder and try again.'
  ])
})

it('shows stale error and resumes live layout reads when saveFolders returns false', async () => {
  const lock = installDeferredLock()
  const onSaved = vi.fn()

  render(<LiveFolderDialog action={{ kind: 'new', keys: [] }} onSaved={onSaved} />)
  const input = screen.getByRole('textbox', { name: 'Folder name' })
  const cancelButton = screen.getByRole('button', { name: 'Cancel' })

  fireEvent.change(input, { target: { value: 'Ops' } })
  // Another window writes the same folder name before locked validation runs.
  writeLayout({ folders: [makeFolder({ id: 'f-other', name: 'Ops' })], loose: [] }, false)

  fireEvent.click(screen.getByRole('button', { name: 'Create folder' }))
  act(() => {
    notifyBotFolders()
  })

  // Frozen snapshot stays active until the failed save resolves.
  expect(cancelButton.hasAttribute('disabled')).toBe(true)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(input.getAttribute('aria-invalid')).toBe('false')

  await lock.release()

  expect(onSaved).not.toHaveBeenCalled()
  expect(cancelButton.hasAttribute('disabled')).toBe(false)
  expect(input.getAttribute('aria-invalid')).toBe('true')
  expect(screen.getAllByRole('alert').map((el) => el.textContent)).toEqual([
    'This name is already in use.',
    'Could not apply the change. Reopen the folder and try again.'
  ])
})

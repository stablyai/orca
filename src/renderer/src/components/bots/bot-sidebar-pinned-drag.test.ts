// @vitest-environment happy-dom

import { afterEach, expect, it, vi } from 'vitest'
import { ROOT_PROJECT_GROUP_HEADER_BUCKET } from '@/components/sidebar/worktree-list/drag/project-group-header-drop'
import { BOT_FOLDER_KEY } from './bot-folder-preference'
import { readFolderLayout } from './bot-sidebar-folders'
import { PINNED_BOTS_BUCKET } from './bot-sidebar-pinned-bucket'
import { dropInBotFolders } from './use-bot-folder-drag'

afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
  document.body.replaceChildren()
})

const row = (id: string, bucket: string) =>
  `<div data-bot-sidebar-entry="${id}" data-project-group-header-id="${id}"
    data-project-group-header-index="0" data-project-group-header-bucket="${bucket}"></div>`

it('files nothing into a folder when a drag ends on a pinned row', async () => {
  const list = document.createElement('div')
  list.innerHTML = `${row('pin', PINNED_BOTS_BUCKET)}<div data-bot-folder="work"></div>${row('loose', ROOT_PROJECT_GROUP_HEADER_BUCKET)}`
  document.body.append(list)
  // The pinned row is still a member of Work, which is what a drop beside it would file into.
  localStorage.setItem(
    BOT_FOLDER_KEY,
    JSON.stringify({ folders: [{ id: 'work', name: 'Work', keys: ['pin'] }], loose: [] })
  )
  const saved = () => readFolderLayout(localStorage.getItem(BOT_FOLDER_KEY))
  vi.stubGlobal('navigator', {
    locks: { request: async (_name: string, commit: () => boolean) => commit() }
  })
  let under: Element | null = null
  document.elementFromPoint = () => under
  const cleared = vi.fn()
  const drop = (canReorder: boolean) =>
    dropInBotFolders(
      new PointerEvent('pointerup'),
      'loose',
      list,
      {
        layout: saved(),
        savedEntries: [],
        visibleEntries: [],
        selectedEntries: [],
        clearSelection: cleared
      },
      ['loose'],
      canReorder,
      true
    )

  under = list.querySelector('[data-bot-sidebar-entry="pin"]')
  drop(true)
  under = list.querySelector('[data-bot-folder="work"]')
  drop(false)
  await vi.waitFor(() => expect(cleared).toHaveBeenCalled())
  expect(saved().folders[0]?.keys).toEqual(['pin', 'loose'])
})

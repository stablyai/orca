import { expect, it } from 'vitest'
import type { BotFolderMirror } from '#shared/bots/folders/bot-folder-mirror'
import { getDefaultUIState } from '#shared/orca-profiles/constants'
import { publishBotSidebarViewChanges } from './runtime-workspace-view-change-events'

it('refreshes a paired phone for folder icon and color edits but not folds', () => {
  const folder = { id: 'team', name: 'Team', keys: ['local/bot'], folded: false }
  let mirror: BotFolderMirror = { folders: [folder] }
  const ui = getDefaultUIState()
  const getUI = () => ({ ...ui, botSidebarFolders: mirror })
  let changed!: (ui: ReturnType<typeof getUI>) => void
  let phone = mirror
  publishBotSidebarViewChanges(
    {
      getUI,
      onUIChanged(listener) {
        changed = listener
        return () => {}
      }
    },
    () => {
      phone = getUI().botSidebarFolders
    }
  )

  const icon = { type: 'letters', text: 'T' } as const
  mirror = { folders: [{ ...folder, icon }] }
  changed(getUI())
  expect(phone.folders[0].icon).toEqual(icon)

  mirror = { folders: [{ ...folder, icon, color: '#ef4444' }] }
  changed(getUI())
  expect(phone.folders[0].color).toBe('#ef4444')

  mirror = { folders: [{ ...folder, icon, color: '#ef4444', folded: true }] }
  changed(getUI())
  expect(phone.folders[0].folded).toBe(false)
})

import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { BotFolderDialog } from './BotFolderDialog'
import { BotFolderRow } from './BotFolderRow'
import type { BotFolder } from './bot-sidebar-folders'

const folder = (value: Partial<BotFolder>): BotFolder => ({
  id: value.name ?? 'folder',
  name: 'Folder',
  icon: 'Layers',
  folded: true,
  keys: [],
  ...value
})
const folders = [
  folder({ name: 'Growth and marketing', icon: 'Megaphone', color: '#f97316', folded: false }),
  folder({ name: 'Engineering', icon: { type: 'letters', text: 'EN' }, color: '#3b82f6' }),
  folder({ name: 'Trips', icon: { type: 'emoji', emoji: '🌴' } }),
  folder({ name: 'Everything else' })
]
const layout = { folders, loose: [] }
const members = Array.from({ length: 3 }, (_, i) => ({
  id: `member-${i}`,
  kind: 'bot' as const,
  bot: makeTestBot({ id: `member-${i}` }),
  home: makeFolderWorkspace({ id: `home-${i}`, isUnread: true })
}))
const noop = () => undefined

const dialog = (tab?: 'Emoji' | 'Letters' | 'Image') =>
  defineFixture({
    width: 480,
    render: () => (
      <BotFolderDialog
        action={{ kind: 'new', keys: [] }}
        layout={layout}
        entries={[]}
        onClose={noop}
        onSaved={noop}
      />
    ),
    interact: () => {
      const trigger = Array.from(document.querySelectorAll('[role="tab"]')).find(
        (el) => el.textContent === tab
      )
      trigger?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
    }
  })

export const newIcon = dialog()
export const newEmoji = dialog('Emoji')
export const newLetters = dialog('Letters')
export const newImage = dialog('Image')

export const changeIcon = defineFixture({
  width: 480,
  render: () => (
    <BotFolderDialog
      action={{ kind: 'icon', folder: folders[1]! }}
      layout={layout}
      entries={[]}
      onClose={noop}
      onSaved={noop}
    />
  )
})

export const rows = defineFixture({
  width: 280,
  render: () => (
    <div className="bg-sidebar p-1">
      {folders.map((value) => (
        <BotFolderRow
          key={value.id}
          row={{
            kind: 'folder',
            id: value.id,
            folder: value,
            members: value.name === 'Engineering' ? members : []
          }}
          permissions={new Set()}
          onReview={noop}
          dragging={false}
          filtered={false}
        />
      ))}
    </div>
  )
})

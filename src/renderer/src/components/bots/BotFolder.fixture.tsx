import { botRefKey } from '@/lib/bot-hosts'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { mascotAvatar } from '../../../../shared/bot-avatar'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { stubBots } from '../../component-fixtures/fixture-bots'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { BotFolderDialog } from './BotFolderDialog'
import { BotFolderRow } from './BotFolderRow'
import type { BotFolder } from './bot-sidebar-folders'
import type { FolderReview } from './bot-folder-attention'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'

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

const dialog = (tab?: 'Icon' | 'Emoji' | 'Letters' | 'Image') =>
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
    interact: async () => {
      if (!tab) {
        return
      }
      document.querySelector<HTMLElement>('[role="dialog"] button[aria-expanded]')?.click()
      while (!document.querySelector('[role="tab"]')) {
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      const trigger = Array.from(document.querySelectorAll('[role="tab"]')).find(
        (el) => el.textContent === tab
      )
      trigger?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
      // The emoji panel loads lazily.
      while (tab === 'Emoji' && !document.querySelector('input[type="search"]')) {
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
    }
  })

export const newFolder = dialog()
export const newIcon = dialog('Icon')
export const newEmoji = dialog('Emoji')
export const newLetters = dialog('Letters')
export const newImage = dialog('Image')

const change = (value: BotFolder) =>
  defineFixture({
    width: 480,
    render: () => (
      <BotFolderDialog
        action={{ kind: 'icon', folder: value }}
        layout={layout}
        entries={[]}
        onClose={noop}
        onSaved={noop}
      />
    )
  })

const addableBots = [
  makeTestBot({ id: 'release', name: 'Release captain', avatar: mascotAvatar('K2') }),
  makeTestBot({ id: 'inbox', name: 'Inbox triage', avatar: mascotAvatar('H1') }),
  makeTestBot({ id: 'docs', name: 'Docs keeper', avatar: mascotAvatar('B1') }),
  makeTestBot({ id: 'bugs', name: 'Bug hunter', avatar: mascotAvatar('F1') })
]
const launchCrew: BotGroup = {
  id: 'launch',
  name: 'Launch crew',
  hostId: 'local',
  folderWorkspaceId: 'home-launch',
  members: addableBots.slice(0, 3).map((bot) => ({ botId: bot.id, sessionId: bot.id })),
  replyMode: { kind: 'mentions' },
  revision: 1,
  folder: 'launch',
  createdAt: 1
}
const addable: BotSidebarSelectionEntry[] = [
  ...addableBots.map((bot) => ({
    id: bot.id,
    kind: 'bot' as const,
    bot,
    home: makeFolderWorkspace({ id: `home-${bot.id}` })
  })),
  {
    id: 'launch',
    kind: 'group',
    group: launchCrew,
    home: makeFolderWorkspace({ id: 'home-launch' })
  }
]
const addDialog = (entries: BotSidebarSelectionEntry[], pick = true) =>
  defineFixture({
    width: 480,
    setup: () =>
      stubBots(addableBots, {
        release: 'Cuts releases and watches the rollout',
        inbox: 'Sorts new mail and drafts replies',
        bugs: 'Reproduces reported bugs and files what it finds'
      }),
    render: () => (
      <BotFolderDialog
        action={{ kind: 'add', folder: folders[0]! }}
        layout={{
          folders: folders.map((f) => (f.name === 'Engineering' ? { ...f, keys: ['bugs'] } : f)),
          loose: []
        }}
        entries={entries}
        onClose={noop}
        onSaved={noop}
      />
    ),
    interact: () => {
      if (pick) {
        document.querySelector<HTMLElement>('[role="checkbox"]')?.click()
      }
    }
  })

export const addMembers = addDialog(addable)
export const addMembersUnpicked = addDialog(addable, false)
export const addMembersLong = addDialog(
  Array.from({ length: 3 }, (_, i) =>
    addable.map((entry) => ({ ...entry, id: `${entry.id}-${i}` }))
  ).flat()
)
export const addMembersEmpty = addDialog([])

export const changeIcon = change(folders[0]!)
export const changeLetters = change(folders[1]!)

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

const askingBots = Array.from({ length: 120 }, (_, i) => makeTestBot({ id: `asking-${i}` }))
const askingMembers = (count: number) =>
  askingBots.slice(0, count).map((bot) => ({
    id: bot.id,
    kind: 'bot' as const,
    bot,
    home: makeFolderWorkspace({ id: `home-${bot.id}` })
  }))
const askingRows = () => (
  <div className="bg-worktree-sidebar p-1">
    {[1, 57, 120, 0].map((count, index) => (
      <BotFolderRow
        key={count}
        row={{
          kind: 'folder',
          id: `asking-${count}`,
          folder: { ...folders[index]!, folded: true },
          members: askingMembers(count)
        }}
        permissions={new Set(askingBots.map(botRefKey))}
        onReview={noop}
        dragging={false}
        filtered={false}
      />
    ))}
  </div>
)
// The 120-bot row is third, so its menu or pill can be the state under test.
const asking = ({
  menu = false,
  pill = false,
  tooltip = false,
  russian = false,
  portuguese = false,
  width = 220
} = {}) =>
  defineFixture({
    width,
    setup: () => stubBots(askingBots),
    render: askingRows,
    interact: async () => {
      if (russian) {
        await setRendererUiLanguage('ru')
      } else if (portuguese) {
        await setRendererUiLanguage('pt')
      }
      const row = document.querySelectorAll<HTMLElement>('[data-bot-folder]')[2]
      if (menu) {
        row?.querySelector<HTMLElement>('[aria-haspopup="menu"]')?.focus()
      }
      if (pill) {
        // A key press first, so the tooltip treats focus as keyboard navigation.
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
        const target = row?.querySelector<HTMLElement>('button[aria-label]:not([aria-haspopup])')
        if (tooltip) {
          target?.dispatchEvent(
            new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' })
          )
        }
        target?.focus()
        if (tooltip) {
          await new Promise((resolve) => setTimeout(resolve, 900))
        }
      }
    }
  })

export const needsYou = asking()
export const needsYouActions = asking({ menu: true })
export const needsYouPillFocus = asking({ pill: true })
export const needsYouTooltip = asking({ pill: true, tooltip: true })
export const needsYouRussian = asking({ russian: true })
export const needsYouRussianActions = asking({ russian: true, menu: true })
export const needsYouRussianWide = asking({ russian: true, width: 320 })
export const needsYouPortuguese = asking({ portuguese: true })
export const needsYouPortugueseWide = asking({ portuguese: true, width: 320 })

// The line is the fixture width minus 67px; each locale's total drops out at its own width.
export const needsYouPriorCutoff = asking({ width: 225 })
export const needsYouRussianTransitionBelow = asking({ russian: true, width: 222 })
export const needsYouRussianTransitionAt = asking({ russian: true, width: 227 })
export const needsYouRussianTransitionAbove = asking({ russian: true, width: 232 })
export const needsYouPortugueseTransitionBelow = asking({ portuguese: true, width: 238 })
export const needsYouPortugueseTransitionAt = asking({ portuguese: true, width: 243 })
export const needsYouPortugueseTransitionAbove = asking({ portuguese: true, width: 248 })
export const needsYouNear295 = asking({ width: 295 })

const mixedBots = Array.from({ length: 4 }, (_, i) => makeTestBot({ id: `mixed-${i}` }))
const mixedRow = (folded: boolean, onReview: (review: FolderReview) => void = noop) => (
  <div className="bg-worktree-sidebar p-1">
    <BotFolderRow
      row={{
        kind: 'folder',
        id: 'mixed',
        folder: { ...folders[0]!, folded },
        members: mixedBots.map((bot) => ({
          id: bot.id,
          kind: 'bot' as const,
          bot,
          home: makeFolderWorkspace({ id: `home-${bot.id}` })
        }))
      }}
      permissions={new Set(mixedBots.slice(0, 2).map(botRefKey))}
      onReview={onReview}
      dragging={false}
      filtered={false}
    />
  </div>
)
const mixed = (width: number, folded: boolean) =>
  defineFixture({
    width,
    setup: () => stubBots(mixedBots),
    render: () => mixedRow(folded)
  })

export const needsYouMixed = mixed(220, true)
export const needsYouMixedWide = mixed(320, true)
export const needsYouExpanded = mixed(240, false)

const manyBots = Array.from({ length: 1200 }, (_, i) => makeTestBot({ id: `many-${i}` }))
const fourDigit = (width: number) =>
  defineFixture({
    width,
    setup: () => stubBots(manyBots),
    render: () => (
      <div className="bg-worktree-sidebar p-1">
        <BotFolderRow
          row={{
            kind: 'folder',
            id: 'four-digit',
            folder: { ...folders[0]!, folded: true },
            members: manyBots.map((bot) => ({
              id: bot.id,
              kind: 'bot' as const,
              bot,
              home: makeFolderWorkspace({ id: `home-${bot.id}` })
            }))
          }}
          permissions={new Set(manyBots.map(botRefKey))}
          onReview={noop}
          dragging={false}
          filtered={false}
        />
      </div>
    )
  })

export const needsYouFourDigit = fourDigit(220)
export const needsYouFourDigitWide = fourDigit(320)

let reviewed = 0
let bubbled = 0
export const needsYouRouting = defineFixture({
  width: 220,
  setup: () => {
    reviewed = 0
    bubbled = 0
    stubBots(mixedBots)
  },
  render: () => (
    <div
      className="bg-worktree-sidebar"
      onClick={() => {
        bubbled += 1
      }}
    >
      <pre data-readout className="whitespace-pre-wrap p-1 text-2xs" />
      {mixedRow(true, (review) => {
        reviewed = review.bots.length
      })}
    </div>
  ),
  interact: async (frame) => {
    const row = frame.querySelector<HTMLElement>('[data-bot-folder]')!
    const pillButton = row.querySelector<HTMLElement>('button[aria-label]:not([aria-haspopup])')!
    pillButton.click()
    await new Promise((resolve) => setTimeout(resolve, 100))
    const pill = `pill: reviewed=${reviewed} bubbled=${bubbled} tag=${pillButton.tagName} focusable=${pillButton.tabIndex}`
    row.querySelector<HTMLElement>('[data-bot-folder-header]')!.click()
    await new Promise((resolve) => setTimeout(resolve, 100))
    const header = `header: reviewed=${reviewed} bubbled=${bubbled}`
    frame.querySelector('[data-readout]')!.textContent = `${pill}\n${header}`
  }
})

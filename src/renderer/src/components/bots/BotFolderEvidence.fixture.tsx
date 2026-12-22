import { defineFixture } from '../../component-fixtures/component-fixture'
import { stubBots } from '../../component-fixtures/fixture-bots'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { botRefKey } from '@/lib/bot-hosts'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import { BotFolderRow } from './BotFolderRow'
import type { BotFolder } from './bot-sidebar-folders'
import type { BotSidebarSelectionEntry as Entry } from './use-bot-sidebar-selection'

const bots = Array.from({ length: 120 }, (_, i) => makeTestBot({ id: `evidence-${i}` }))
const members = (count: number): Entry[] =>
  bots.slice(0, count).map((bot) => ({
    id: bot.id,
    kind: 'bot' as const,
    bot,
    home: makeFolderWorkspace({ id: `home-${bot.id}` })
  }))
const folder: BotFolder = {
  id: 'evidence',
  name: 'Evidence',
  icon: 'Layers',
  folded: true,
  keys: []
}
const rows = () => (
  <div className="bg-worktree-sidebar p-1">
    {[1, 57, 120, 0].map((count) => (
      <BotFolderRow
        key={count}
        row={{ kind: 'folder', id: `evidence-${count}`, folder, members: members(count) }}
        permissions={new Set(bots.map(botRefKey))}
        onReview={() => {}}
        dragging={false}
        filtered={false}
      />
    ))}
  </div>
)

const labels = (language: 'en' | 'ru' | 'pt', width = 220) =>
  defineFixture({
    width,
    setup: () => stubBots(bots),
    render: rows,
    interact: async (frame) => {
      if (language !== 'en') {
        await setRendererUiLanguage(language)
      }
      const readout = document.createElement('pre')
      readout.className = 'whitespace-pre-wrap bg-sidebar p-2 text-2xs'
      const fits = [...frame.querySelectorAll<HTMLElement>('[data-bot-folder]')].map((row) => {
        const line = row.querySelector<HTMLElement>('span.relative')
        const measure = line?.querySelector<HTMLElement>(':scope > span[aria-hidden]')
        const pill = line?.querySelector<HTMLElement>('button')
        const total = line?.querySelector<HTMLElement>(':scope > span[id]')
        const hidden = total ? getComputedStyle(total).position === 'absolute' : null
        const lineW = line?.getBoundingClientRect().width ?? 0
        const pillW = pill?.getBoundingClientRect().width ?? 0
        const totalW = measure?.getBoundingClientRect().width ?? 0
        const gap = line ? Number.parseFloat(getComputedStyle(line).columnGap) || 0 : 0
        const needed = totalW + gap
        const room = lineW - pillW
        return `fit: line=${lineW.toFixed(6)} pill=${pillW.toFixed(6)} total=${totalW.toFixed(6)} gap=${gap.toFixed(6)} needed=${needed.toFixed(6)} room=${room.toFixed(6)} margin=${(room - needed).toFixed(6)} hidden=${hidden}`
      })
      readout.textContent = [
        ...[...frame.querySelectorAll('[aria-label], [aria-expanded]')].map((element) => {
          const label = element.getAttribute('aria-label')
          const describedBy = element.getAttribute('aria-describedby')
          const described = describedBy ? document.getElementById(describedBy)?.textContent : null
          return label
            ? `${element.tagName}: ${label}`
            : described
              ? `${element.tagName}: describedby=${described}`
              : `${element.tagName}: expanded=${element.getAttribute('aria-expanded')}`
        }),
        ...fits
      ].join('\n')
      frame.append(readout)
    }
  })

export const accessibleNames = labels('en')
export const accessibleNamesRussian = labels('ru')
export const accessibleNamesPortuguese = labels('pt')
// One pixel either side of a measured cutoff: the 120-attention row flips between them.
export const accessibleNamesEnglishCutoffBelow = labels('en', 224)
export const accessibleNamesEnglishCutoffAbove = labels('en', 225)
export const accessibleNamesRussianCutoffBelow = labels('ru', 240)
export const accessibleNamesRussianCutoffAbove = labels('ru', 241)
export const accessibleNamesPortugueseCutoffBelow = labels('pt', 266)
export const accessibleNamesPortugueseCutoffAbove = labels('pt', 267)

let reviewed = 0
let bubbled = 0
const hitTest = (width: number) =>
  defineFixture({
    width,
    setup: () => {
      reviewed = 0
      bubbled = 0
      stubBots(bots)
    },
    render: () => (
      <div
        className="bg-worktree-sidebar"
        onClick={() => {
          bubbled += 1
        }}
      >
        <pre data-readout className="whitespace-pre-wrap p-1 text-2xs" />
        <BotFolderRow
          row={{ kind: 'folder', id: 'hit', folder, members: members(120) }}
          permissions={new Set(bots.map(botRefKey))}
          onReview={(review) => {
            reviewed = review.bots.length
          }}
          dragging={false}
          filtered={false}
        />
      </div>
    ),
    interact: async (frame) => {
      const row = frame.querySelector<HTMLElement>('[data-bot-folder]')!
      const pill = row.querySelector<HTMLElement>('button[aria-label]:not([aria-haspopup])')!
      const menu = row.querySelector<HTMLElement>('[aria-haspopup="menu"]')!
      const rect = () => pill.getBoundingClientRect()
      const before = rect()
      // Focus is the hover-equivalent reveal: the slot is already reserved.
      menu.focus()
      await new Promise((resolve) => setTimeout(resolve, 50))
      const after = rect()
      const y = before.top + before.height / 2
      const right = document.elementFromPoint(before.right - 1, y)
      const left = document.elementFromPoint(before.left + 1, y)
      const lines = [
        `width ${width} pill before: ${before.left.toFixed(1)}..${before.right.toFixed(1)}`,
        `pill after menu: ${after.left.toFixed(1)}..${after.right.toFixed(1)}`,
        `unchanged: ${before.left === after.left && before.right === after.right}`,
        `right edge in pill: ${Boolean(right && pill.contains(right))}`,
        `left edge in pill: ${Boolean(left && pill.contains(left))}`
      ]
      right?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      lines.push(`right click: reviewed=${reviewed} bubbled=${bubbled}`)
      left?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
      lines.push(`left click: reviewed=${reviewed} bubbled=${bubbled}`)
      frame.querySelector('[data-readout]')!.textContent = lines.join('\n')
    }
  })

export const hitTest220 = hitTest(220)
export const hitTest240 = hitTest(240)
export const hitTest295 = hitTest(295)

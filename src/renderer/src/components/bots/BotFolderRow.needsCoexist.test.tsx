// @vitest-environment happy-dom
// 主人 2026-12-25 裁定「needs-you 的徽标保留第二行」：文件夹行只留第二行 FolderBadges 的
// `data-bot-badge="needs"`，行尾 BotFolderNeedsYou 对文件夹行不再渲染（Pinned 头部与 bot/群聊行不动）。
// 本文件按「只一枚」口径守门：needs>0 → 第二行 1 枚 + 行尾 0 枚 + Pinned 头部仍 1 枚；needs=0 → 全 0。
// 在全栈 v13 的产品改动之前，第一条应红（行尾仍有一枚）；之后转绿。
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  needsYou: 0,
  pinnedCount: 0,
  running: { sessions: 0, runningBots: 0, doneUnread: 0 }
}))
const waitingReview = vi.hoisted(() => ({
  bots: [{ id: 'bot-a' }],
  permissions: new Set<string>(),
  rooms: []
}))

vi.mock('./folders/bot-folder-attention', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useFolderAttention: (_members: unknown, _permissions: unknown, pinned?: boolean) => ({
    count: pinned ? state.pinnedCount : state.needsYou,
    waiting: () => waitingReview
  }),
  useFolderRunning: () => state.running
}))

import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTestBot } from '../../../../shared/bots/core/bot.test-fixture'
import type { BotSidebarSelectionEntry as Entry } from './sidebar/ordering/use-bot-sidebar-selection'
import type { FolderRow } from './folders/bot-sidebar-folders'
import { BotFolderRow, BotPinnedHeader } from './folders/BotFolderRow'

afterEach(() => {
  cleanup()
  state.needsYou = 0
  state.pinnedCount = 0
  state.running = { sessions: 0, runningBots: 0, doneUnread: 0 }
})

const entry = (id: string): Entry =>
  ({
    kind: 'bot',
    id,
    bot: makeTestBot({ id, name: id, folderWorkspaceId: `fw-${id}` }),
    home: makeFolderWorkspace({ id: `fw-${id}`, folderPath: `/bots/${id}` })
  }) as Entry

const makeRow = (members: Entry[]): FolderRow<Entry> =>
  ({
    kind: 'folder',
    id: 'folder:f1',
    folder: { id: 'f1', name: 'Ops', icon: 'Layers', folded: false, keys: [] },
    members
  }) as unknown as FolderRow<Entry>

function renderRow() {
  const onReview = vi.fn()
  const utils = render(
    <ConfirmationDialogProvider>
      <TooltipProvider>
        <BotFolderRow
          row={makeRow([entry('a')])}
          permissions={new Set()}
          onReview={onReview}
          dragging={false}
          filtered={false}
        />
      </TooltipProvider>
    </ConfirmationDialogProvider>
  )
  return { ...utils, onReview }
}

const secondLineNeeds = () => document.querySelectorAll<HTMLButtonElement>('[data-bot-badge="needs"]')
const rowEndNeeds = () =>
  [...document.querySelectorAll<HTMLButtonElement>('button[aria-label]')].filter((b) =>
    (b.getAttribute('aria-label') ?? '').startsWith('Ops · ')
  )

const pinnedHeaderRow = () =>
  render(
    <ConfirmationDialogProvider>
      <TooltipProvider>
        <BotPinnedHeader
          list={
            {
              pinned: {
                folded: true,
                listed: ['pin-1'],
                reached: [entry('p1')],
                own: new Set(['pin-1'])
              },
              permissions: new Set()
            } as never
          }
          onReview={vi.fn()}
        />
      </TooltipProvider>
    </ConfirmationDialogProvider>
  )

describe('只一枚口径：BotFolderRow needs-you controls (owner 2026-12-25)', () => {
  it('needs-you > 0: second-line [data-bot-badge="needs"] is the ONLY needs control on a folder row (row-end BotFolderNeedsYou gone)', () => {
    state.needsYou = 2
    const { onReview } = renderRow()
    const inLine = secondLineNeeds()
    const atEnd = rowEndNeeds()
    expect(inLine.length, 'second-line [data-bot-badge="needs"] count').toBe(1)
    expect(atEnd.length, 'row-end BotFolderNeedsYou button count').toBe(0)
    // The single control is not a dead one: clicking it opens the review.
    fireEvent.click(inLine[0]!)
    expect(onReview, 'needs control calls onReview').toHaveBeenCalledTimes(1)
    expect(onReview).toHaveBeenCalledWith(waitingReview)
  })

  it('counter-case: with no needs-you count neither control renders', () => {
    state.needsYou = 0
    renderRow()
    expect(secondLineNeeds().length).toBe(0)
    expect(rowEndNeeds().length).toBe(0)
  })

  it('Pinned header (folded) still renders exactly one Pinned · N need you control', () => {
    state.pinnedCount = 2
    pinnedHeaderRow()
    const pinned = [...document.querySelectorAll<HTMLButtonElement>('button[aria-label]')].filter((b) =>
      (b.getAttribute('aria-label') ?? '').startsWith('Pinned · ')
    )
    expect(pinned.length, 'Pinned header needs-you control count').toBe(1)
    expect(pinned[0]!.getAttribute('aria-label')).toBe('Pinned · 2 need you')
    // counter-case: pinned count 0 → none
    cleanup()
    state.pinnedCount = 0
    pinnedHeaderRow()
    const none = [...document.querySelectorAll<HTMLButtonElement>('button[aria-label]')].filter((b) =>
      (b.getAttribute('aria-label') ?? '').startsWith('Pinned · ')
    )
    expect(none.length, 'Pinned header with zero').toBe(0)
  })
})

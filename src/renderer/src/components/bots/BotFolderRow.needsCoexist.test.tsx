// @vitest-environment happy-dom
// Coexistence guards after the #81922 rebase (eb38c219ed1). Upstream's BotFolderNeedsYou sits in
// the row-end badge slot while our FolderBadges keeps a `needs` badge in the second line, so a
// folder with a needs-you count renders TWO needs controls. These tests RECORD that current state
// (they do not claim it is right): if the owner rules 「只留一枚」, they go red on purpose.
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  needsYou: 0,
  running: { sessions: 0, runningBots: 0, doneUnread: 0 }
}))
const waitingReview = vi.hoisted(() => ({
  bots: [{ id: 'bot-a' }],
  permissions: new Set<string>(),
  rooms: []
}))

vi.mock('./folders/bot-folder-attention', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useFolderAttention: () => ({ count: state.needsYou, waiting: () => waitingReview }),
  useFolderRunning: () => state.running
}))

import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import type { BotSidebarSelectionEntry as Entry } from './sidebar/ordering/use-bot-sidebar-selection'
import type { FolderRow } from './folders/bot-sidebar-folders'
import { BotFolderRow } from './folders/BotFolderRow'

afterEach(() => {
  cleanup()
  state.needsYou = 0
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

describe('#81922 coexistence: BotFolderRow needs-you controls (record current state)', () => {
  it('records that BOTH a second-line `data-bot-badge="needs"` and a row-end BotFolderNeedsYou render when needs-you > 0', () => {
    state.needsYou = 2
    const { onReview } = renderRow()
    const inLine = secondLineNeeds()
    const atEnd = rowEndNeeds()
    // Guard for 「只留一枚」: if one of the two is removed, this expectation must be updated (it is
    // meant to go red so the decision is not silent).
    expect(inLine.length, 'second-line [data-bot-badge="needs"] count').toBe(1)
    expect(atEnd.length, 'row-end BotFolderNeedsYou button count').toBe(1)
    expect(atEnd[0]!.getAttribute('aria-label')).toBe('Ops · 2 need you')
    // Both press the same review handler, so neither is a dead control.
    fireEvent.click(inLine[0]!)
    fireEvent.click(atEnd[0]!)
    expect(onReview, 'both needs controls call onReview').toHaveBeenCalledTimes(2)
    expect(onReview).toHaveBeenCalledWith(waitingReview)
  })

  it('counter-case: with no needs-you count neither control renders', () => {
    state.needsYou = 0
    renderRow()
    expect(secondLineNeeds().length).toBe(0)
    expect(rowEndNeeds().length).toBe(0)
  })
})

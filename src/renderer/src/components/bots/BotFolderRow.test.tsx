// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { publishBots } from '@/lib/bot-catalog-snapshot'
import { botRefKey } from '@/lib/bot-hosts'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import { BotFolderRow } from './BotFolderRow'
import type { BotSidebarSelectionEntry } from './use-bot-sidebar-selection'

const bots = Array.from({ length: 4 }, (_, i) => makeTestBot({ id: `folder-test-${i}` }))
const members: BotSidebarSelectionEntry[] = bots.map((bot) => ({
  id: bot.id,
  kind: 'bot',
  bot,
  home: makeFolderWorkspace({ id: `home-${bot.id}` })
}))

function renderRow(onReview: () => void) {
  publishBots(bots)
  render(
    <TooltipProvider>
      <BotFolderRow
        row={{
          kind: 'folder',
          id: 'team',
          folder: { id: 'team', name: 'Team', icon: 'Layers', folded: true, keys: [] },
          members
        }}
        permissions={new Set(bots.slice(0, 2).map(botRefKey))}
        onReview={onReview}
        dragging={false}
        filtered={false}
      />
    </TooltipProvider>
  )
}

afterEach(cleanup)

describe('BotFolderRow counts', () => {
  it('keeps the whole attention count apart from the fold control', async () => {
    const onReview = vi.fn()
    renderRow(onReview)
    const pill = screen.getByRole('button', { name: '2 need you' })
    const name = screen.getByRole('button', { name: 'Team' })

    pill.focus()
    await userEvent.keyboard('{Enter}')
    await userEvent.keyboard(' ')
    expect(onReview).toHaveBeenCalledTimes(2)

    name.focus()
    await userEvent.keyboard('{Enter}')
    expect(onReview).toHaveBeenCalledTimes(2)
  })

  it('describes the folder with the total while keeping the action name', () => {
    renderRow(vi.fn())
    const name = screen.getByRole('button', { name: 'Team' })
    const described = name.getAttribute('aria-describedby')
    expect(described).toBeTruthy()
    expect(document.getElementById(described!)?.textContent).toBe('4 bots')
    expect(screen.getByRole('button', { name: '2 need you' })).toBeTruthy()
  })
})

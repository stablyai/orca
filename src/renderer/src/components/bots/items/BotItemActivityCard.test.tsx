// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotItemEvent } from '../../../../../shared/bots/bot-items'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { BotItemActivityList } from './BotItemActivityList'

afterEach(cleanup)

const agent = { kind: 'bot', botId: fixtureCos.id, chatId: 'chat-home' } as const
it('labels each opened field of a two-field edit above its own before and after', () => {
  const edit: BotItemEvent = {
    id: 'e1',
    kind: 'edited',
    actor: agent,
    data: {
      fields: {
        title: { from: 'Fix B', to: 'Merge fix B' },
        doneMeans: { from: 'Merged', to: 'Merged and tagged' }
      }
    },
    at: 1
  }
  render(
    <TooltipProvider>
      <BotItemActivityList
        bot={fixtureCos}
        item={makeTestBotItem(1, { owner: { botId: fixtureCos.id, name: fixtureCos.name } })}
        events={[edit]}
      />
    </TooltipProvider>
  )
  for (const toggle of screen.getAllByRole('button', { expanded: false })) {
    fireEvent.click(toggle)
  }
  const blocks = ['title', 'done means'].map(
    (label) => screen.getByText(label, { exact: true }).parentElement?.textContent
  )
  expect(blocks).toEqual(['titleFix BMerge fix B', 'done meansMergedMerged and tagged'])
})

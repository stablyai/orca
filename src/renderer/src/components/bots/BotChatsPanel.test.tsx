// @vitest-environment happy-dom
// A run this computer still holds a message for, or couldn't send one to, stays in the list.
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { fixtureChat, fixtureCos, stubBotPanel } from '@/component-fixtures/fixture-bot-panel'
import { installSharedBotHostCatalog } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { SharedBotHeldState } from '../../../../shared/bots/shared-with-me/shared-bot-hosts'
import { BotChatsTab } from './BotChatsPanel'

afterEach(cleanup)

const runs = ['Run 3', 'Run 2', 'Run 1'].map((title, index) =>
  fixtureChat(title, title, { origin: 'automation', foldableRunOf: 'a', lastActiveAt: 9 - index })
)

async function shownRuns(state: SharedBotHeldState): Promise<string[]> {
  Reflect.set(window, 'api', {})
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the Chats tab reads no activity.
  stubBotPanel({ needsYou: [], running: [], recent: [] } as never, fixtureCos, runs)()
  const hosts = [{ environmentId: 'e', held: [{ sessionId: 'Run 2', state }] }]
  Reflect.set(window.api, 'sharedBotHosts', {
    onChanged: () => () => {},
    list: async () => ({ hosts, sharing: true })
  })
  const stop = installSharedBotHostCatalog()
  await act(async () => {
    render(
      <TooltipProvider>
        <BotChatsTab bot={fixtureCos} />
      </TooltipProvider>
    )
  })
  await screen.findByText('Run 3')
  const shown = runs.map((run) => run.title).filter((title) => screen.queryByText(title))
  stop()
  cleanup()
  return shown
}

it('folds no run with a message waiting or not sent', async () => {
  expect(await shownRuns('waiting')).toEqual(['Run 3', 'Run 2', 'Run 1'])
  expect(await shownRuns('not_sent')).toEqual(['Run 3', 'Run 2', 'Run 1'])
  expect(await shownRuns('delivered')).toEqual(['Run 3'])
})

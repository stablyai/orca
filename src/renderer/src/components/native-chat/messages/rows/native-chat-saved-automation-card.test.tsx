// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { EVENT_ONLY_SCHEDULE } from '../../../../../../shared/automation-event-triggers'
import type { BotAutomationFacts } from '../../../../../../shared/bots/bot-automation-rows'
import { webhookRuleId } from '../../../../../../shared/connector-webhook-contract'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { nativeChatSavedAutomationDrawsWebhookCard } from '../../../../../../shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import { setWebhookHostTransportForTests } from '../../../bots/webhooks/webhook-host-client'
import { webhookSummaryFixture } from '../../../bots/webhooks/webhook-summary.test-fixture'
import { NativeChatAutomationSavedRow } from '../../automation-run/NativeChatAutomationSavedRow'
import { NativeChatVisualOwnerContext } from '../../media/visuals/native-chat-visual-owner'
import { MessageRow } from './NativeChatMessageRow'

const HOOK = 'wh_SavedRowCardTe01'

let container: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  setWebhookHostTransportForTests(async (_target, method) => {
    if (method === 'webhooks.card') {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: answers webhooks.card, whose result is a WebhookSummary.
      return webhookSummaryFixture({ hookId: HOOK }) as never
    }
    throw new Error(`unexpected ${method}`)
  })
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  setWebhookHostTransportForTests(null)
})

const PLAIN: BotAutomationFacts = {
  id: 'auto-1',
  name: 'Failed payment follow-up',
  enabled: true,
  nextRunAt: 0,
  updatedAt: 0,
  ...EVENT_ONLY_SCHEDULE,
  workspaceId: null,
  bot: { botId: 'bot-1' }
}
const HOOKED: BotAutomationFacts = {
  ...PLAIN,
  on: [{ id: webhookRuleId(HOOK), source: 'webhook', event: 'call' }]
}

const OWNER = { target: { kind: 'local' }, sessionId: 's1', worktreeId: 'folder:fw-1' } as const
const settle = (): Promise<void> =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)))
const copyButton = (): HTMLButtonElement | undefined =>
  [...container.querySelectorAll('button')].find((button) => button.textContent === 'Copy URL')

const saved = (automation: BotAutomationFacts): NativeChatMessage => ({
  id: `saved-${automation.id}`,
  role: 'system',
  source: 'transcript',
  timestamp: 1,
  blocks: [],
  automationSaved: { change: 'created', resultsTo: 'chat', automation }
})

// The transcript's own row, which sends a wait to its wait row before the saved row.
async function drawRow(message: NativeChatMessage): Promise<void> {
  act(() =>
    root.render(
      <TooltipProvider>
        <NativeChatVisualOwnerContext.Provider value={OWNER}>
          <MessageRow message={message} expandSignal={false} onScrollMessageToTop={() => {}} />
        </NativeChatVisualOwnerContext.Provider>
      </TooltipProvider>
    )
  )
  await settle()
}

it('draws the Copy URL card exactly where the shared rule says a saved row is a card', async () => {
  const card = saved(HOOKED)
  expect(nativeChatSavedAutomationDrawsWebhookCard(card.automationSaved)).toBe(true)
  await drawRow(card)
  expect(copyButton()).toBeDefined()

  // No webhook: the saved row, no card.
  const plain = saved({ ...PLAIN, id: 'auto-2' })
  expect(nativeChatSavedAutomationDrawsWebhookCard(plain.automationSaved)).toBe(false)
  await drawRow(plain)
  expect(container.textContent).toContain(PLAIN.name)
  expect(copyButton()).toBeUndefined()

  // A wait a hook can end: its wait row, no card.
  const wait = saved({ ...HOOKED, id: 'auto-3', once: {} })
  expect(nativeChatSavedAutomationDrawsWebhookCard(wait.automationSaved)).toBe(false)
  await drawRow(wait)
  expect(container.textContent).toContain(PLAIN.name)
  expect(copyButton()).toBeUndefined()
})

it('keeps the saved row itself on the shared rule, even for a wait a hook can end', async () => {
  const wait = saved({ ...HOOKED, id: 'auto-4', once: {} })
  act(() =>
    root.render(
      <TooltipProvider>
        <NativeChatVisualOwnerContext.Provider value={OWNER}>
          <NativeChatAutomationSavedRow saved={wait.automationSaved!} timestamp={0} />
        </NativeChatVisualOwnerContext.Provider>
      </TooltipProvider>
    )
  )
  await settle()
  expect(nativeChatSavedAutomationDrawsWebhookCard(wait.automationSaved)).toBe(false)
  expect(copyButton()).toBeUndefined()
})

it('draws a replaced webhook card as its saved row, with no card', async () => {
  const message = saved({ ...HOOKED, id: 'auto-5' })
  message.automationSaved!.webhookSuperseded = true
  await drawRow(message)
  expect(container.textContent).toContain(PLAIN.name)
  expect(copyButton()).toBeUndefined()
})

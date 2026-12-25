// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { Bot } from '../../../../../shared/bot-types'
import { setWebhookHostTransportForTests } from './webhook-host-client'
import { webhookSummaryFixture } from './webhook-summary.test-fixture'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the card and the row read only a bot's id and name.
const BOT = vi.hoisted(() => ({ id: 'bot-1', name: 'billing', hostId: 'local' }) as unknown as Bot)
vi.mock('@/components/bots/bot-workspace', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useBotForChat: () => BOT
}))

import { NativeChatWebhookCard } from '@/components/native-chat/NativeChatWebhookCard'
import { WebhookHookRow } from './WebhookHookRow'

const answers: (() => void)[] = []

beforeEach(() => {
  answers.length = 0
  setWebhookHostTransportForTests((_target, method, params) => {
    if (method === 'webhooks.sample') {
      return new Promise((resolve) => {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: answers webhooks.sample, whose result is a call id.
        answers.push(() => resolve({ callId: 'call-1' } as never))
      })
    }
    if (method === 'webhooks.card' && 'hookId' in params) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: answers webhooks.card, whose result is a WebhookSummary.
      return Promise.resolve(webhookSummaryFixture({ hookId: String(params.hookId) }) as never)
    }
    return Promise.reject(new Error(`unexpected ${method}`))
  })
})

afterEach(() => {
  cleanup()
  setWebhookHostTransportForTests(null)
})

const TARGET = { kind: 'local' } as const
const views = {
  'chat card': (hookId: string) => (
    <NativeChatWebhookCard
      owner={{ target: TARGET, sessionId: 's1', worktreeId: 'folder:fw-1' }}
      hookId={hookId}
    />
  ),
  'Webhooks row': (hookId: string) => (
    <WebhookHookRow
      target={TARGET}
      summary={webhookSummaryFixture({ hookId })}
      refreshError={null}
      bot={BOT}
      defaultOpen
    />
  )
}

it.each([
  ['chat card', 'wh_SendButtonCard01'],
  ['Webhooks row', 'wh_SendButtonRow001']
] as const)('turns Send off on the %s until its sample is answered', async (name, hookId) => {
  render(
    <TooltipProvider>
      <ConfirmationDialogProvider>{views[name](hookId)}</ConfirmationDialogProvider>
    </TooltipProvider>
  )
  const send = await screen.findByRole<HTMLButtonElement>('button', {
    name: 'Send a sample call'
  })
  expect(send.disabled).toBe(false)

  fireEvent.click(send)
  expect(answers).toHaveLength(1)
  expect(send.disabled).toBe(true)

  await act(async () => answers[0]!())
  expect(send.disabled).toBe(false)
})

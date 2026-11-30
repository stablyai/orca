// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { WebhookCallRow } from '../../../../../shared/rpc-contract/webhooks-params'

const calls = vi.hoisted(() => ({ rows: [] as WebhookCallRow[] }))
vi.mock('./use-webhook-data', () => ({
  useWebhookCalls: () => ({ status: 'ready', value: calls.rows })
}))

import { WebhookRecentCalls } from './WebhookRecentCalls'

afterEach(cleanup)

function renderCalls(count: number): void {
  calls.rows = Array.from({ length: count }, (_, i) => ({
    kind: 'call',
    callId: `call_${i}`,
    receivedAt: 1_000_000 - i,
    state: 'queued'
  }))
  render(
    <WebhookRecentCalls
      target={{ kind: 'local' } as never}
      hookId="wh_1"
      botName="Reviewer"
      resultsTo="chat"
    />,
    { wrapper: TooltipProvider }
  )
}

it('lists six calls whole rather than hiding one behind Show all', () => {
  renderCalls(6)
  expect(screen.getAllByRole('listitem')).toHaveLength(6)
  expect(screen.queryByRole('button', { name: 'Show all' })).toBeNull()
  cleanup()
  renderCalls(7)
  expect(screen.getAllByRole('listitem')).toHaveLength(5)
  expect(screen.getByRole('button', { name: 'Show all' })).toBeTruthy()
})

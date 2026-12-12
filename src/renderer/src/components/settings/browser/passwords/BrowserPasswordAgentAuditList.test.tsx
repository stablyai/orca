// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type {
  BrowserPasswordAgentAuditCaller,
  BrowserPasswordAgentAuditRecord
} from '../../../../../../shared/browser/passwords/browser-password-agent-access'
import { BrowserPasswordAgentAuditList } from './BrowserPasswordAgentAuditList'

const bots = vi.hoisted((): { enabled: boolean; list: { id: string; name: string }[] } => ({
  enabled: true,
  list: []
}))
vi.mock('@/lib/bot-catalog', () => ({
  useBots: (enabled: boolean) => (enabled ? bots.list : []),
  useBotsEnabled: () => bots.enabled
}))

const record = (
  at: number,
  caller: BrowserPasswordAgentAuditCaller
): BrowserPasswordAgentAuditRecord => ({
  at,
  entryId: 'e1',
  pageOrigin: 'https://login.example.test',
  browserProfileId: 'default',
  caller,
  action: 'login',
  approval: 'allow-rule',
  result: 'signed_in'
})

function showRecords(read: () => Promise<BrowserPasswordAgentAuditRecord[] | null>): void {
  vi.stubGlobal('api', { browserPasswords: { listAgentAudit: read } })
  render(<BrowserPasswordAgentAuditList browserProfileId="default" entryId="e1" />)
}

beforeEach(() => {
  bots.enabled = true
  bots.list = []
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it.each([
  ['cannot be opened', async () => null],
  [
    'fails to load',
    async () => {
      throw new Error('made-up read failure')
    }
  ]
])(
  'says the record could not be read when it %s, not that no agent used the login',
  async (_label, read) => {
    showRecords(read)
    await screen.findByText('Could not read the agent sign-ins for this login.')
    expect(screen.queryByText('No agent has used this login.')).toBeNull()
  }
)

it('says no agent has used the login when the record holds none', async () => {
  showRecords(async () => [])
  await screen.findByText('No agent has used this login.')
})

it('names an allowed bot by its id while bots are off, and a bot with no id as deleted', async () => {
  bots.enabled = false
  showRecords(async () => [
    record(2, { kind: 'bot', id: 'bot-1', verified: true }),
    record(1, { kind: 'bot', id: null, verified: false })
  ])
  await screen.findByText('Bot bot-1')
  expect(screen.getAllByText('Deleted bot')).toHaveLength(1)
})

it('with bots on, names a listed bot and calls one no longer listed deleted', async () => {
  bots.list = [{ id: 'bot-1', name: 'Scout' }]
  showRecords(async () => [
    record(2, { kind: 'bot', id: 'bot-1', verified: true }),
    record(1, { kind: 'bot', id: 'bot-2', verified: true })
  ])
  await screen.findByText('Scout')
  expect(screen.getAllByText('Deleted bot')).toHaveLength(1)
})

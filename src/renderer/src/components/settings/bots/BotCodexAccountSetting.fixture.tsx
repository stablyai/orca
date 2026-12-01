import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { Bot } from '../../../../../shared/bot-types'
import type { CodexManagedAccountSummary } from '../../../../../shared/agent-accounts/managed-account-types'
import { base } from '../../bots/bot-connectors-host-fixture'
import { BotCodexAccountSetting } from './BotCodexAccountSetting'

// Settings › Bots › Agent's Codex account row, with made-up accounts.
const account = (id: string, email: string): CodexManagedAccountSummary => ({
  id,
  email,
  managedHomeRuntime: 'host',
  createdAt: 1,
  updatedAt: 1,
  lastAuthenticatedAt: 1
})
const ACCOUNTS = [
  account('acct-work', 'work@example.com'),
  account('acct-personal', 'personal@example.com')
]
const bot = (codexAccountId?: string): Bot => ({
  ...base,
  name: 'Researcher',
  agent: 'codex',
  ...(codexAccountId ? { codexAccountId } : {})
})
const listing = (result: CodexManagedAccountSummary[] | 'failed') => (): void => {
  window.api.codexAccounts.list = async () => {
    if (result === 'failed') {
      throw new Error('codexAccounts:list failed')
    }
    return { accounts: result, activeAccountId: 'acct-personal' }
  }
}
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 150))
const openPicker = async (): Promise<void> => {
  await settle()
  const trigger = document.querySelector<HTMLElement>('[aria-label="Codex account"]')
  trigger?.dispatchEvent(
    new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })
  )
  await settle()
}
const update = async (): Promise<Bot | null> => null

export const followsSelection = defineFixture({
  width: 420,
  setup: listing(ACCOUNTS),
  render: () => <BotCodexAccountSetting bot={bot()} update={update} />,
  interact: settle
})

export const assigned = defineFixture({
  width: 420,
  setup: listing(ACCOUNTS),
  render: () => <BotCodexAccountSetting bot={bot('acct-work')} update={update} />,
  interact: settle
})

export const assignedOpen = defineFixture({
  width: 420,
  setup: listing(ACCOUNTS),
  render: () => <BotCodexAccountSetting bot={bot('acct-work')} update={update} />,
  interact: openPicker
})

export const removed = defineFixture({
  width: 420,
  setup: listing(ACCOUNTS),
  render: () => <BotCodexAccountSetting bot={bot('acct-gone')} update={update} />,
  interact: settle
})

export const listUnavailable = defineFixture({
  width: 420,
  setup: listing('failed'),
  render: () => <BotCodexAccountSetting bot={bot('acct-work')} update={update} />,
  interact: settle
})

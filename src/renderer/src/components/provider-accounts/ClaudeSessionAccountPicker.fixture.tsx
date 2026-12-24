import { useState } from 'react'
import { AgentIcon } from '../agent/icons/AgentIcon'
import { TerminalTabLeadingIcon } from '../tab-bar/terminal-tabs/TerminalTabLeadingIcon'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { ClaudeAccountMarker, ClaudeSessionAccountControl } from './ClaudeSessionAccountPicker'
import type { ClaudeSessionAccountSnapshot } from '../../../../shared/agent-session/lifecycle/accounts/claude-session-account'

const account: ClaudeSessionAccountSnapshot = {
  accountId: 'work',
  pinned: true,
  canChoose: true,
  fence: 1,
  accounts: [
    { id: 'personal', label: 'Personal', number: 1, available: true },
    { id: 'work', label: 'Work', number: 2, available: true },
    { id: 'review', label: 'Reviews', number: 3, available: true }
  ]
}

export const choices = defineFixture({
  width: 390,
  render: () => (
    <div className="flex flex-col items-start gap-4 p-4">
      <div className="flex items-center gap-4">
        {account.accounts.map((row) => (
          <ClaudeAccountMarker key={row.id} number={row.number} label={row.label} />
        ))}
      </div>
      <ClaudeSessionAccountControl account={account} choose={async () => {}} />
    </div>
  ),
  interact: (frame) => {
    frame.querySelector<HTMLButtonElement>('button')?.dispatchEvent(
      new PointerEvent('pointerdown', {
        bubbles: true,
        button: 0,
        pointerType: 'mouse',
        ctrlKey: false
      })
    )
  }
})

export const started = defineFixture({
  width: 320,
  render: () => (
    <div
      className="relative h-8"
      data-pane-title-surface={
        document.documentElement.classList.contains('dark') ? 'dark' : 'light'
      }
    >
      <div className="pane-title-bar">
        <ClaudeSessionAccountControl
          account={{ ...account, canChoose: false }}
          choose={async () => {}}
        />
      </div>
    </div>
  )
})

function Sessions({ numbered }: { numbered: boolean }) {
  return (
    <div className="flex items-center gap-3 border-b border-border pb-3">
      {account.accounts.map((row) => (
        <div
          key={row.id}
          className="flex items-center gap-1 rounded-md bg-accent px-2 py-1 text-2xs"
        >
          <TerminalTabLeadingIcon
            agent="claude"
            activityStatus="inactive"
            shell={undefined}
            showUnreadActivity={false}
            isActive
            identity={
              numbered ? <ClaudeAccountMarker number={row.number} label={row.label} /> : undefined
            }
          />
          {row.label}
        </div>
      ))}
    </div>
  )
}

function InteractiveChoice({ followsDefault = false }: { followsDefault?: boolean }) {
  const [chosen, setChosen] = useState({ ...account, pinned: !followsDefault })
  return (
    <div className="flex flex-col items-start gap-4 p-2">
      <Sessions numbered />
      <ClaudeSessionAccountControl
        account={chosen}
        choose={async (choice) =>
          setChosen({ ...chosen, pinned: choice !== null, accountId: choice?.accountId ?? null })
        }
      />
    </div>
  )
}

export const before = defineFixture({
  width: 390,
  render: () => (
    <div className="flex flex-col items-start gap-4 p-2">
      <Sessions numbered={false} />
      <div className="h-6">
        <AgentIcon agent="claude" size={12} />
      </div>
    </div>
  )
})

export const after = defineFixture({
  width: 390,
  render: () => <InteractiveChoice />,
  interact: async (frame) => {
    frame
      .querySelector<HTMLButtonElement>('button')
      ?.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })
      )
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    document
      .querySelector<HTMLElement>('[role="menuitemradio"][data-state="unchecked"]:last-child')
      ?.click()
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    if (!frame.querySelector('button[aria-label="Claude account: Reviews"]')) {
      throw new Error('Account choice did not update')
    }
  }
})

export const pinCurrentDefault = defineFixture({
  width: 390,
  render: () => <InteractiveChoice followsDefault />,
  interact: async (frame) => {
    const button = frame.querySelector<HTMLButtonElement>('button')
    if (!button?.textContent?.includes('Default:')) {
      throw new Error('Default account is not distinguished')
    }
    button.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })
    )
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    const row = [...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((item) =>
      item.textContent?.includes('Work')
    )
    if (row?.getAttribute('data-state') !== 'unchecked') {
      throw new Error('Active default cannot be explicitly pinned')
    }
    row.click()
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    if (button.textContent?.includes('Default:')) {
      throw new Error('Current account was not pinned')
    }
  }
})

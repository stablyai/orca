import { defineFixture } from '../../component-fixtures/component-fixture'
import type { AgentCliUpdateHost } from '@/store/slices/runtime-host-updates/agent-cli-updates'
import { StatusBarAttentionPill } from '../status-bar/attention/StatusBarAttentionPill'
import { AgentCliUpdateCard } from './AgentCliUpdateCard'

const host: AgentCliUpdateHost = {
  updates: [
    {
      agent: 'codex',
      installedVersion: '0.169.1',
      latestVersion: '0.172.0',
      command: 'codex update',
      runnable: true
    },
    {
      agent: 'opencode',
      installedVersion: '2.0.16',
      latestVersion: '2.4.1',
      command: 'opencode upgrade',
      runnable: true
    },
    {
      agent: 'kimi',
      installedVersion: '0.18.0',
      latestVersion: '2.7.3',
      command: 'brew upgrade kimi-code',
      runnable: false
    },
    {
      agent: 'hermes',
      installedVersion: '0.23.3',
      latestVersion: '0.23.4',
      command: 'hermes update',
      runnable: false
    }
  ],
  runs: {}
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 300))

/** With the status bar hidden the card is the only way back to the list; expanded, Manual rows show. */
export const hiddenBarListOpen = defineFixture({
  width: 380,
  store: { agentCliUpdates: new Map([['', host]]), statusBarVisible: false },
  interact: async (frame) => {
    frame.querySelector<HTMLButtonElement>('[data-cli-list-toggle]')?.click()
    await settle()
  },
  render: () => (
    <div className="bg-card p-2 text-foreground">
      <AgentCliUpdateCard />
    </div>
  )
})

/** Opening the status bar pill's list steps the card aside; both show the same rows. */
export const popoverHidesCard = defineFixture({
  width: 420,
  store: { agentCliUpdates: new Map([['', host]]) },
  interact: async (frame) => {
    frame.querySelector<HTMLButtonElement>('[data-fixture-segment] button')?.click()
    await settle()
  },
  render: () => (
    <div className="flex h-[30rem] flex-col justify-between bg-card p-2 text-foreground">
      <AgentCliUpdateCard />
      <div data-fixture-segment className="flex justify-end">
        <StatusBarAttentionPill />
      </div>
    </div>
  )
})

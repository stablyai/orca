import { defineFixture } from '../../../component-fixtures/component-fixture'
import { Activity, type ReactNode } from 'react'
import { withBotConnectorRuntime } from '@/lib/bot-connector-host-calls.test-fixture'
import { useAppStore } from '@/store'
import type { ExternalConversationLink } from '../../../../../shared/connectors/external-conversation-link'
import { settle, twoOfEach } from '../../bots/bot-connectors-host-fixture'
import { BotSlackSetupProvider } from '../../bots/slack/BotSlackSetupProvider'
import {
  NativeChatSlackMirrorContext,
  type NativeChatSlackMirror
} from './native-chat-slack-mirror'
import { NativeChatSlackMirrorItem } from './NativeChatSlackMirrorItem'
import {
  NativeChatSlackMirrorPostLine,
  NativeChatSlackMirrorTag
} from './NativeChatSlackMirrorPost'

const link = (fields: Partial<ExternalConversationLink>): ExternalConversationLink => ({
  source: 'slack',
  externalId: 'T1:C9:1792.9:U5',
  sessionId: 's',
  agent: 'claude',
  paneKey: 'chat:s',
  bot: { kind: 'bot', botId: 'atlas' },
  place: '#eng',
  opener: { role: 'member', name: 'Sam Lee' },
  mirror: true,
  createdAt: 1,
  ...fields
})

function mirror(fields: Partial<ExternalConversationLink>): NativeChatSlackMirror {
  return {
    bot: () => null,
    botName: 'Atlas',
    sessionId: 's',
    link: link(fields),
    anyPosted: true,
    setOn: async () => true,
    post: async () => true,
    status: async () => ({ channelName: '#eng', customize: true })
  }
}

function Frame({ value, children }: { value: NativeChatSlackMirror; children: ReactNode }) {
  return (
    <NativeChatSlackMirrorContext.Provider value={value}>
      <div className="native-chat-appearance @container flex flex-col items-end gap-3 bg-background p-4 text-2xs text-chat-foreground-faint">
        {children}
      </div>
    </NativeChatSlackMirrorContext.Provider>
  )
}

const ITEM = 'orca:send-1'

export const on = defineFixture({
  width: 520,
  render: () => (
    <Frame value={mirror({ mirrorPosts: { [ITEM]: { state: 'posted', at: 1 } } })}>
      <NativeChatSlackMirrorTag />
      <NativeChatSlackMirrorPostLine itemId="x" post={{ state: 'posting', at: 1 }} />
      <NativeChatSlackMirrorPostLine
        itemId="y"
        post={{ state: 'failed', at: 1, error: 'transient' }}
      />
      <div className="flex w-full">
        <NativeChatSlackMirrorItem />
      </div>
    </Frame>
  )
})

export const off = defineFixture({
  width: 520,
  render: () => (
    <Frame value={mirror({ mirror: false })}>
      <div className="flex w-full">
        <NativeChatSlackMirrorItem />
      </div>
    </Frame>
  )
})

export const menu = defineFixture({
  width: 520,
  render: () => (
    <Frame value={mirror({})}>
      <div className="flex w-full pt-48">
        <NativeChatSlackMirrorItem />
      </div>
    </Frame>
  ),
  interact: async (frame) => {
    const trigger = frame.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')
    trigger?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
})

const updateBot = { ...twoOfEach, name: 'Atlas' }
const approvalUrl = 'https://slack.com/oauth/v2/authorize?client_id=fixture&state=fixture'
const primaryTeam = {
  state: 'installed',
  teamId: 'T1',
  appId: 'A1',
  botUserId: 'UB1',
  installerUserId: 'U1'
}
const upgradeTeam = {
  ...primaryTeam,
  teamId: 'T2',
  appId: 'A2',
  botUserId: 'UB2',
  updateAvailable: true
}
let setupAttempts = 0

function ApprovalChat() {
  const visible = useAppStore((state) => state.activeView === 'terminal')
  return (
    <Activity mode={visible ? 'visible' : 'hidden'}>
      <Frame
        value={{
          ...mirror({ externalId: 'T2:C9:1792.9:U5', mirror: false }),
          bot: () => updateBot,
          status: async () => ({ channelName: '#eng', customize: false })
        }}
      >
        <div className="flex min-h-80 w-full items-end">
          <NativeChatSlackMirrorItem />
        </div>
      </Frame>
    </Activity>
  )
}

async function waitFor(read: () => boolean, failure: string): Promise<void> {
  for (let tries = 0; tries < 60; tries++) {
    if (read()) {
      return
    }
    await settle(50)
  }
  throw new Error(failure)
}

function approvalVisible(): boolean {
  const dialog = document.querySelector('[role="dialog"]')
  return Boolean(
    dialog?.getClientRects().length && dialog.textContent?.includes('Waiting for Slack')
  )
}

export const permissionUpdate = defineFixture({
  width: 600,
  store: { activeView: 'terminal' },
  setup: () => {
    setupAttempts = 0
    Reflect.set(window.api, 'botSlack', {
      state: async () => ({
        ok: true,
        value: { ...primaryTeam, teams: [primaryTeam, upgradeTeam] }
      }),
      setUpApp: async ({ botId, teamId }: { botId: string; teamId: string }) => {
        setupAttempts++
        return botId === updateBot.id && teamId === upgradeTeam.teamId
          ? { ok: true, value: { appId: upgradeTeam.appId, authorizeUrl: approvalUrl } }
          : { ok: false, error: 'wrong_workspace' }
      }
    })
    Reflect.set(window.api, 'shell', { ...window.api.shell, openUrl: async () => {} })
    withBotConnectorRuntime(window.api)
  },
  render: () => (
    <BotSlackSetupProvider>
      <ApprovalChat />
    </BotSlackSetupProvider>
  ),
  interact: async (frame) => {
    const trigger = frame.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')
    trigger?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
    await waitFor(() => {
      const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (entry) => entry.textContent?.trim() === 'Update in Slack'
      )
      item?.click()
      return Boolean(item)
    }, 'Missing Update in Slack action')
    await waitFor(() => {
      const confirm = [
        ...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')
      ].find((button) => button.textContent?.trim() === 'Update in Slack')
      confirm?.click()
      return Boolean(confirm)
    }, 'Missing Slack update confirmation')
    await waitFor(approvalVisible, 'The linked Slack workspace did not reach approval')
    useAppStore.setState({ activeView: 'settings' })
    await waitFor(() => !trigger?.getClientRects().length, 'The chat did not hide')
    useAppStore.setState({ activeView: 'terminal' })
    await waitFor(() => Boolean(trigger?.getClientRects().length), 'The chat did not return')
    await settle(100)
    if (!approvalVisible() || setupAttempts !== 1) {
      throw new Error('Returning to the chat restarted Slack approval')
    }
  }
})

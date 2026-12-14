import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { AutomationBotTarget } from '../../../../../shared/automations/automation-definition'
import type { Bot, BotLarkApp } from '../../../../../shared/bot-types'
import { AutomationBotTargetFields } from './AutomationBotTargetFields'
import { refreshBotLark } from '@/lib/bot-lark-state'
import { useAppStore } from '@/store'

const APP_A: BotLarkApp = {
  appId: 'cli_a1b2c3d4e5f60001',
  region: 'lark',
  botName: 'Work Helper',
  tenantName: 'Northstar Labs',
  ownerOpenId: 'ou_owner_maya'
}
const APP_B: BotLarkApp = {
  appId: 'cli_b1b2c3d4e5f60002',
  region: 'lark',
  botName: 'Work Helper',
  tenantName: 'Northstar Labs',
  ownerOpenId: 'ou_owner_maya'
}

const bot = (preferred?: string): Bot => ({
  id: 'bot-scout',
  name: 'Scout',
  hostId: 'local',
  folder: 'scout',
  folderWorkspaceId: 'fw-scout',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  larkApps: [APP_A, APP_B],
  ...(preferred ? { preferredLarkAppId: preferred } : {}),
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1
})

/** Shots fix the UI language, whatever this computer's is, so the same shot can be retaken. */
function shotsIn(locale: 'en' | 'zh'): () => void {
  return () => {
    const settings = useAppStore.getState().settings
    useAppStore.setState({ settings: settings ? { ...settings, uiLanguage: locale } : settings })
  }
}

const target: AutomationBotTarget = { botId: 'bot-scout', runsIn: 'new', resultsTo: 'feishu' }

/** The host's own status for the app: no ownerOpenId is the explicit "not paired yet" state. */
function stubUnpairedLarkApp(): void {
  Reflect.set(window, 'api', {
    runtime: {
      call: async (args: { method: string; params?: unknown }) =>
        args.method === 'bots.lark.state'
          ? {
              ok: true,
              result: {
                ok: true,
                value: {
                  apps: [
                    {
                      appId: APP_A.appId,
                      region: 'lark',
                      botId: 'bot-scout',
                      botName: 'Work Helper',
                      wsState: 'connected',
                      pairingCode: '246810'
                    }
                  ]
                }
              }
            }
          : { ok: true, result: { ok: true, value: {} } }
    }
  })
  void refreshBotLark('local')
}

/** The editor's Send results to row when the result goes to the bot's Feishu DM: it names the app
 *  that would send, or points at the settings that choose one. */
function Form({ which }: { which: Bot }) {
  return (
    <aside className="w-[320px] border-l border-border/50 bg-muted/20 px-5 py-5">
      <AutomationBotTargetFields
        target={target}
        bot={which}
        threadReplies
        hasEventThread={false}
        onChange={() => {}}
      />
    </aside>
  )
}

export const preferred = defineFixture({
  width: 340,
  setup: shotsIn('en'),
  render: () => <Form which={bot(APP_B.appId)} />
})
export const noPreference = defineFixture({
  width: 340,
  setup: shotsIn('en'),
  render: () => <Form which={bot()} />
})
export const singleApp = defineFixture({
  width: 340,
  setup: shotsIn('en'),
  render: () => <Form which={{ ...bot(), larkApps: [APP_A] }} />
})
export const preferredGone = defineFixture({
  width: 340,
  setup: shotsIn('en'),
  render: () => <Form which={{ ...bot('cli_cccccccccccccccc'), larkApps: [APP_A] }} />
})

// The same states in Simplified Chinese, as a person there sees them.
export const zhPreferred = defineFixture({
  width: 340,
  setup: shotsIn('zh'),
  render: () => <Form which={bot(APP_B.appId)} />
})
export const zhNoPreference = defineFixture({
  width: 340,
  setup: shotsIn('zh'),
  render: () => <Form which={bot()} />
})
export const zhSingleApp = defineFixture({
  width: 340,
  setup: shotsIn('zh'),
  render: () => <Form which={{ ...bot(), larkApps: [APP_A] }} />
})
export const zhPreferredGone = defineFixture({
  width: 340,
  setup: shotsIn('zh'),
  render: () => <Form which={{ ...bot('cli_cccccccccccccccc'), larkApps: [APP_A] }} />
})

/** The chosen app exists on the host but has no paired owner yet: say so, do not claim it posts. */
function PairingForm({ which }: { which: Bot }) {
  return (
    <aside className="w-[320px] border-l border-border/50 bg-muted/20 px-5 py-5">
      <AutomationBotTargetFields
        target={target}
        bot={which}
        threadReplies
        hasEventThread={false}
        onChange={() => {}}
      />
    </aside>
  )
}

export const preferredNeedsPairing = defineFixture({
  width: 340,
  setup: () => {
    shotsIn('en')()
    stubUnpairedLarkApp()
  },
  render: () => <PairingForm which={bot(APP_A.appId)} />
})

export const zhPreferredNeedsPairing = defineFixture({
  width: 340,
  setup: () => {
    shotsIn('zh')()
    stubUnpairedLarkApp()
  },
  render: () => <PairingForm which={bot(APP_A.appId)} />
})

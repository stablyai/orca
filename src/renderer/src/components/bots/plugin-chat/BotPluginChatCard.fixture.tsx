import { PLUGIN_DECLARATIVE_MESSAGES } from '#shared/plugins/declarative/plugin-declarative-message-names'
import { PLUGIN_FRAME_IPC_CHANNEL } from '#shared/plugins/frames/plugin-frame-guest'
import { pluginEvent } from '#shared/plugins/frames/plugin-protocol'
import { BotConnectorPageShown, BotConnectorRowKey } from '@/lib/bots/settings/bot-connector-page'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { base } from '../connectors/bot-connectors-host-fixture'
import { BotPluginChatCard } from './BotPluginChatCard'

const ACCOUNT = {
  id: 'samples.acme-chat/acme-chat/chat.example.com/7',
  pluginKey: 'samples.acme-chat',
  appName: 'Acme Chat',
  name: 'Scout'
}
const INVENTED_BOT = {
  ...base,
  id: 'bot-scout',
  name: 'Scout',
  pluginAccounts: [ACCOUNT],
  members: [
    { id: '5002', name: 'Daniel Cho', source: 'plugin', workspaceId: ACCOUNT.id },
    { id: '5003', name: 'Priya Nair', source: 'plugin', workspaceId: ACCOUNT.id }
  ]
}

export const card = defineFixture({
  width: 460,
  render: () => (
    <ConfirmationDialogProvider>
      <BotPluginChatCard
        bot={INVENTED_BOT}
        account={ACCOUNT}
        title={{ service: 'Acme Chat', name: 'Scout' }}
      />
    </ConfirmationDialogProvider>
  ),
  interact: (frame) => frame.querySelector<HTMLButtonElement>('button[aria-expanded]')?.click()
})

function connectorPage(showPanel: boolean) {
  const page = 'fixture-connector'
  return defineFixture({
    width: 460,
    setup() {
      const runtime = window.api.runtime
      window.api = {
        ...window.api,
        runtime: {
          ...runtime,
          call: async (request) => {
            if (request.method !== 'bots.plugin.state') {
              return runtime.call(request)
            }
            return {
              id: 'fixture',
              ok: true,
              _meta: { runtimeId: 'fixture' },
              result: {
                ok: true,
                value: {
                  apps: [
                    {
                      pluginKey: ACCOUNT.pluginKey,
                      app: 'acme-chat',
                      name: 'Acme Chat',
                      fields: [],
                      ...(showPanel ? { connectorPanelId: 'details' } : {})
                    }
                  ],
                  accounts: [
                    {
                      id: ACCOUNT.id,
                      botId: INVENTED_BOT.id,
                      state: 'connected',
                      owner: { id: '5001', name: 'Pat' }
                    }
                  ]
                }
              }
            }
          }
        },
        plugins: {
          ...window.api.plugins,
          readPanelEntry: async () => ({
            html: '',
            sessionToken: 'fixture',
            ui: 'components',
            guest: { partition: 'fixture', url: 'about:blank' }
          })
        }
      }
    },
    render: () => (
      <ConfirmationDialogProvider>
        <BotConnectorPageShown.Provider value={page}>
          <BotConnectorRowKey.Provider value={page}>
            <BotPluginChatCard
              bot={INVENTED_BOT}
              account={ACCOUNT}
              title={{ service: 'Acme Chat', name: 'Scout' }}
            />
          </BotConnectorRowKey.Provider>
        </BotConnectorPageShown.Provider>
      </ConfirmationDialogProvider>
    ),
    interact: async (frame) => {
      if (!showPanel) {
        return
      }
      const tick = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      for (let attempt = 0; attempt < 60; attempt += 1) {
        const guest = frame.querySelector('webview')
        if (guest) {
          Reflect.set(guest, 'send', () => undefined)
          const event = Object.assign(new Event('ipc-message'), {
            channel: PLUGIN_FRAME_IPC_CHANNEL,
            args: [
              pluginEvent(PLUGIN_DECLARATIVE_MESSAGES.render, {
                document: 'fixture',
                revision: 1,
                tree: {
                  type: 'Stack',
                  props: { gap: 'sm' },
                  children: [
                    { type: 'Text', props: { weight: 'medium' }, children: ['Connection details'] },
                    {
                      type: 'Badge',
                      props: { tone: 'success' },
                      children: ['Messages are enabled']
                    }
                  ]
                }
              })
            ]
          })
          guest.dispatchEvent(event)
          await tick()
          await tick()
          if (frame.textContent?.includes('Messages are enabled')) {
            return
          }
        }
        await tick()
      }
      throw new Error('The seeded connector panel did not render')
    }
  })
}

export const connectorBefore = connectorPage(false)
export const connectorAfter = connectorPage(true)

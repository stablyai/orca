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

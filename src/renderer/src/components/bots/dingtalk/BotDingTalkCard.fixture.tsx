import { defineFixture } from '../../../component-fixtures/component-fixture'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { base } from '../connectors/bot-connectors-host-fixture'
import { DingTalkCardView } from './BotDingTalkCard'
import type { DingTalkConnectorState } from '../../../../../shared/connector-bot-dingtalk-contract'
import { LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE } from '../../../../../shared/connectors/local-connector-host-contract'

const app = {
  botId: base.id,
  clientId: 'ding_demo_42',
  ownerStaffId: 'owner-fixture',
  ownerName: 'Lin Chen',
  robotName: 'Demo Robot'
}
const bot = {
  ...base,
  dingtalkApp: { clientId: app.clientId },
  members: [
    { source: 'dingtalk', workspaceId: app.clientId, id: 'example-staff', name: 'Demo member' }
  ]
}

function Example({
  connection,
  deliveryRejected
}: Pick<DingTalkConnectorState, 'connection' | 'deliveryRejected'>) {
  return (
    <ConfirmationDialogProvider>
      <div className="bg-background p-4">
        <DingTalkCardView bot={bot} app={{ ...app, connection, deliveryRejected }} defaultOpen />
      </div>
    </ConfirmationDialogProvider>
  )
}

export const connected = defineFixture({
  width: 460,
  render: () => <Example connection="connected" />
})
export const rejected = defineFixture({
  width: 460,
  render: () => <Example connection="connected" deliveryRejected />
})
export const authError = defineFixture({
  width: 460,
  render: () => <Example connection="auth_error" />
})

export const unreadable = defineFixture({
  width: 460,
  render: () => (
    <ConfirmationDialogProvider>
      <div className="bg-background p-4">
        <DingTalkCardView
          bot={bot}
          startupError={LOCAL_CONNECTOR_CREDENTIALS_UNREADABLE}
          defaultOpen
        />
      </div>
    </ConfirmationDialogProvider>
  )
})

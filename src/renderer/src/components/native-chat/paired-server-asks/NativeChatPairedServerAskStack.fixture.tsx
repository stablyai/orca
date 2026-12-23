import { defineFixture } from '../../../component-fixtures/component-fixture'
import { PairedServerAskCardView } from './NativeChatPairedServerAskStack'

// A paired server's agents asked an agent here; its Home chat asks once for the whole server.
export const card = defineFixture({
  width: 760,
  render: () => (
    <PairedServerAskCardView
      card={{
        kind: 'server_access',
        messageId: 'msg_1',
        waitingMessageIds: ['msg_1'],
        environmentId: 'env_dev_linux',
        serverName: 'dev-linux',
        botId: 'mac-lead',
        rootSession: '',
        from: { label: 'dev-linux', sender: null },
        subject: '',
        body: '',
        createdAt: '2026-11-22 10:00:00'
      }}
      botName="mac-lead"
      submitting={undefined}
      onDecide={() => {}}
    />
  )
})

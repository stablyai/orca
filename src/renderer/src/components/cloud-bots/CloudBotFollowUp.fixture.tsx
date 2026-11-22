import { defineFixture } from '../../component-fixtures/component-fixture'
import { CloudBotFollowUp } from './CloudBotFollowUp'

const send = async (): Promise<boolean> => true

export const closed = defineFixture({
  width: 480,
  render: () => (
    <div className="p-4">
      <CloudBotFollowUp pending={false} onSend={send} />
    </div>
  )
})

export const open = defineFixture({
  width: 480,
  render: () => (
    <div className="p-4">
      <CloudBotFollowUp pending={false} onSend={send} defaultOpen />
    </div>
  )
})

export const sending = defineFixture({
  width: 480,
  render: () => (
    <div className="p-4">
      <CloudBotFollowUp pending onSend={send} defaultOpen />
    </div>
  )
})

import { defineFixture } from '../../../component-fixtures/component-fixture'
import { SshTargetStatusRow } from './SshTargetStatusRow'

export const narrowPopover = defineFixture({
  width: 252,
  render: () => (
    <div className="w-[220px] rounded-xl border border-border bg-popover p-1.5 text-popover-foreground">
      <SshTargetStatusRow
        targetId="ssh-reconn"
        label="prod-us-west-2-bastion.example.internal"
        status="reconnection-failed"
      />
    </div>
  )
})

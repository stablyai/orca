import { defineFixture } from '../../component-fixtures/component-fixture'
import { CloudBotApprovalDialog } from './CloudBotApprovalDialog'
import { REVIEW_DIFF, STALE_DIFF } from './cloud-bots-fixture-data'
import { approval } from '../../../../shared/cloud-bots/cloud-bots-wire-fixture-samples'
import type { ApprovalView } from '../../../../shared/cloud-bots/cloud-bots-conversation-wire'

const APPROVAL = approval as ApprovalView
const noop = (): void => {}

export const ready = defineFixture({
  width: 760,
  render: () => (
    <div className="h-[640px]">
      <CloudBotApprovalDialog
        open
        onOpenChange={noop}
        approval={APPROVAL}
        diff={{ state: 'ready', value: REVIEW_DIFF, refreshing: false, reload: noop }}
        onDecide={async () => null}
      />
    </div>
  )
})

/** The head moved after the approval opened: deciding is off until the new diff is loaded. */
export const staleApproval = defineFixture({
  width: 760,
  render: () => (
    <div className="h-[640px]">
      <CloudBotApprovalDialog
        open
        onOpenChange={noop}
        approval={APPROVAL}
        diff={{ state: 'ready', value: STALE_DIFF, refreshing: false, reload: noop }}
        onDecide={async () => null}
      />
    </div>
  )
})

export const loading = defineFixture({
  width: 760,
  render: () => (
    <div className="h-[480px]">
      <CloudBotApprovalDialog
        open
        onOpenChange={noop}
        approval={APPROVAL}
        diff={{ state: 'loading', reload: noop }}
        onDecide={async () => null}
      />
    </div>
  )
})

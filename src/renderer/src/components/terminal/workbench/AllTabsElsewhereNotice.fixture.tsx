import { defineFixture } from '../../../component-fixtures/component-fixture'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import { SplitPaneLanding } from '../../tab-group/landing/SplitPaneLanding'
import { AllTabsElsewhereNoticeView } from './AllTabsElsewhereNotice'

/** The workspace's window when tab windows hold every tab: the landing stays, the notice sits above it. */
export const allTabsOut = defineFixture({
  width: 720,
  render: () => (
    <ConfirmationDialogProvider>
      <div className="relative" style={{ height: 520 }}>
        <SplitPaneLanding
          worktreeId="wt"
          groupId="g"
          autoFocus={false}
          onClosePane={undefined}
          header={
            <AllTabsElsewhereNoticeView
              windowLabel="Window 4"
              movingBack={false}
              onShowWindow={() => undefined}
              onMoveBack={() => undefined}
            />
          }
        />
      </div>
    </ConfirmationDialogProvider>
  )
})

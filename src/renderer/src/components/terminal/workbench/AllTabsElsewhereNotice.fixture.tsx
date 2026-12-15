import { defineFixture } from '../../../component-fixtures/component-fixture'
import { useAppStore } from '@/store/index'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import TabGroupSplitLayout from '../../tab-group/TabGroupSplitLayout'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { workspaceIdentityOf } from '../../../../../shared/window-ownership/window-claims'
import { AllTabsElsewhereSurface } from './AllTabsElsewhereNotice'

const WT = 'repo-orca::/repo/orca/acme-api'

/** The workspace's window after its only group's tab popped out: no group is left here. */
function OwnerWindow(): React.JSX.Element {
  const layout = useAppStore((state) => state.layoutByWorktree[WT])
  const focusedGroupId = useAppStore((state) => state.activeGroupIdByWorktree[WT])
  return (
    <ConfirmationDialogProvider>
      <div className="relative flex h-[560px] border border-border bg-background">
        {layout ? (
          <TabGroupSplitLayout
            layout={layout}
            worktreeId={WT}
            focusedGroupId={focusedGroupId}
            isWorktreeActive
          />
        ) : null}
        <AllTabsElsewhereSurface worktreeId={WT} hasLayout={Boolean(layout)} />
      </div>
    </ConfirmationDialogProvider>
  )
}

export const allTabsOut = defineFixture({
  width: 760,
  store: {
    activeWorktreeId: WT,
    unifiedTabsByWorktree: { [WT]: [] },
    groupsByWorktree: { [WT]: [] },
    layoutByWorktree: {},
    activeGroupIdByWorktree: {}
  },
  setup: () => {
    setWindowOwnershipSnapshot({
      claims: [
        {
          windowKey: 'w4',
          claims: [
            { kind: 'group', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WT, groupId: 'g' }
          ],
          windowNumber: 4
        }
      ],
      ownerByWorkspace: {},
      splitByWorkspace: {
        [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, WT)]: [{ windowKey: 'w4', tabIds: ['t1'] }]
      }
    })
  },
  render: () => <OwnerWindow />
})

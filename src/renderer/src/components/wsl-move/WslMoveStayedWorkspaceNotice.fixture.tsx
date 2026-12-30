import { defineFixture } from '../../component-fixtures/component-fixture'
import type { WslMoveStayedWorkspace } from '../../../../shared/wsl-move/wsl-move-stayed-workspace'
import { WslMoveStayedWorkspaceNoticeView } from './WslMoveStayedWorkspaceNotice'

const notice = (kept: Partial<WslMoveStayedWorkspace>, width = 720) =>
  defineFixture({
    width,
    render: () => (
      <WslMoveStayedWorkspaceNoticeView
        workspace={{
          environmentId: 'wsl:Ubuntu',
          worktreeId: 'app::/mnt/z/trees/wt',
          distro: 'Ubuntu',
          ...kept
        }}
        onClose={() => undefined}
      />
    )
  })

export const folderMissing = notice({ tabsKept: 'folder-missing', textKept: true })
export const hostOutdated = notice({ tabsKept: 'host-outdated', textOpensAtNextStart: true })
export const hostHasTabs = notice({ tabsKept: 'host-has-tabs' })
const arrived = { textOpensAtNextStart: true, outputKept: true, chatsKept: true }
export const tabsArrived = notice(arrived)
export const tabsArrivedNarrow = notice(arrived, 320)

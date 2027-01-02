import { defineFixture } from '../../../component-fixtures/component-fixture'
import { useAppStore } from '@/store'
import { noteRemoteBrowserFirstAddressFailed } from '@/lib/browser/navigation/remote-browser-failed-first-address'
import { RemoteBrowserNewTabPage } from './remote-browser-new-tab-page'

const page = { environmentId: 'env-1', remotePageId: 'remote-1' }

export const addressNeverArrived = defineFixture({
  width: 640,
  setup: () => {
    useAppStore.getState().setRemoteBrowserPageHandle('page-1', page)
    noteRemoteBrowserFirstAddressFailed(
      page,
      'https://example.com/dashboard',
      new Error('The connection to the server was lost.')
    )
  },
  render: () => (
    <div className="relative bg-background" style={{ height: 320 }}>
      <RemoteBrowserNewTabPage
        browserPageId="page-1"
        blank
        worktreeId="wt-1"
        onOpenUrl={() => {}}
      />
    </div>
  )
})

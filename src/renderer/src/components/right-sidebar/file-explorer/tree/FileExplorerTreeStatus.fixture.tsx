import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { FileExplorerTreeStatus } from './FileExplorerTreeStatus'

const LONG_PATH_ERROR =
  "EACCES: permission denied, scandir '/Users/alexandria.hernandez/Projects/platform/monorepo/services/customer-identity-and-access-management/packages/shared-contracts/generated'"

export const longPathReadError = defineFixture({
  width: 280,
  render: () => (
    <div className="h-40 bg-background">
      <FileExplorerTreeStatus isLoading={false} error={LONG_PATH_ERROR} isEmpty />
    </div>
  ),
  interact: (frame) => {
    const status = frame.firstElementChild?.firstElementChild
    if (!(status instanceof HTMLElement)) {
      throw new Error('expected the file-explorer read-error status')
    }
    const textRange = document.createRange()
    textRange.selectNodeContents(status)
    if (textRange.getBoundingClientRect().width > status.clientWidth) {
      throw new Error('The file-explorer read error must wrap inside the sidebar')
    }
  }
})

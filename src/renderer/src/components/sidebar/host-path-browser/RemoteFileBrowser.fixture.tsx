import { defineFixture } from '../../../component-fixtures/component-fixture'
import { RemoteFileBrowser } from './RemoteFileBrowser'

const LONG_PATH =
  '/home/dev/workspaces/acme_platform/services/billing_reconciliation_worker/packages/ledger_snapshots/fixtures/2024_q3_exports'

// A typed path through a file shows the "isn't a directory in <path>" error under the input.
export const longPathTypedError = defineFixture({
  width: 464,
  setup: () => {
    window.api.ssh.browseDir = async () => ({
      resolvedPath: LONG_PATH,
      entries: [{ name: 'release_notes_md', isDirectory: false }],
      pathFlavor: 'posix'
    })
  },
  render: () => (
    <RemoteFileBrowser
      targetId="ssh-fixture"
      initialPath={LONG_PATH}
      onSelect={() => {}}
      onCancel={() => {}}
    />
  ),
  interact: async (frame) => {
    const doc = frame.ownerDocument
    const input = frame.querySelector<HTMLInputElement>('input')
    if (!input) {
      return
    }
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
      input,
      'release_notes_md/'
    )
    input.dispatchEvent(new Event('input', { bubbles: true }))
    for (let attempt = 0; attempt < 120; attempt += 1) {
      if (doc.getElementById('remote-file-browser-path-error')) {
        return
      }
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }
})

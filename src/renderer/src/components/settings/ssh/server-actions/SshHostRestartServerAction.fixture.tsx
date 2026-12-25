import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { SshManagedServerStatus } from '../../../../../../shared/remote-runtime/ssh/ssh-types'
import { SshHostRestartServerDialog } from './SshHostRestartServerAction'
import {
  clickDialogConfirm,
  expectHostErrorWraps,
  hostSocketError
} from './server-action-error-fixture'

const status: SshManagedServerStatus = {
  kind: 'managed',
  environmentId: 'env-devbox-2',
  launchSessionEnded: true
}

// A failed restart quotes the host's socket path; it must wrap inside the standard-width dialog.
export const restartFailed = defineFixture({
  setup: () => {
    Object.assign(window.api.runtimeEnvironments, {
      managedOrcad: { restart: () => Promise.reject(hostSocketError('restart')) }
    })
  },
  render: () => (
    <div className="h-[360px] bg-background">
      <SshHostRestartServerDialog
        status={status}
        open
        onOpenChange={() => {}}
        onChanged={() => {}}
      />
    </div>
  ),
  interact: async () => {
    clickDialogConfirm()
    await expectHostErrorWraps()
  }
})

import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { SshTarget } from '../../../../../../shared/remote-runtime/ssh/ssh-types'
import { SshHostKeepServerVersionDialog } from './SshHostKeepServerVersionDialog'
import {
  clickDialogConfirm,
  expectHostErrorWraps,
  hostSocketError
} from './server-action-error-fixture'

const target: SshTarget = {
  id: 'ssh-devbox-2',
  label: 'devbox-2',
  host: 'devbox-2.example',
  port: 22,
  username: 'dev',
  orcadFence: { environmentId: 'env-devbox-2', sourceChangedAt: '2026-12-01T00:00:00.000Z' }
}

// A failed keep quotes the host's socket path; it must wrap inside the standard-width dialog.
export const keepFailed = defineFixture({
  setup: () => {
    Object.assign(window.api.runtimeEnvironments, {
      managedOrcad: { keepServerVersion: () => Promise.reject(hostSocketError('keep')) }
    })
  },
  render: () => (
    <div className="h-[360px] bg-background">
      <SshHostKeepServerVersionDialog
        target={target}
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

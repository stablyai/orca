import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { SshTarget } from '../../../../../../shared/remote-runtime/ssh/ssh-types'
import { SshHostDeltaMoveDialog } from './SshHostDeltaMoveDialog'
import { expectHostErrorWraps, hostSocketError } from './server-action-error-fixture'

const target: SshTarget = {
  id: 'ssh-devbox-2',
  label: 'devbox-2',
  host: 'devbox-2.example',
  port: 22,
  username: 'dev'
}

// A failed preview quotes the host's socket path; it must wrap inside the standard-width dialog.
export const previewFailed = defineFixture({
  setup: () => {
    Object.assign(window.api.runtimeEnvironments, {
      managedOrcad: { previewDeltaMove: () => Promise.reject(hostSocketError('preview')) }
    })
  },
  render: () => {
    const api = window.api.runtimeEnvironments.managedOrcad
    return api ? (
      <div className="h-[360px] bg-background">
        <SshHostDeltaMoveDialog
          api={api}
          target={target}
          onClose={() => {}}
          onFinished={() => {}}
        />
      </div>
    ) : null
  },
  interact: expectHostErrorWraps
})

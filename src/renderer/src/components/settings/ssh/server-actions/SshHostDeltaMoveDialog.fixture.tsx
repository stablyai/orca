import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { SshTarget } from '../../../../../../shared/remote-runtime/ssh/ssh-types'
import { SshHostDeltaMoveDialog } from './SshHostDeltaMoveDialog'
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

// The server already has the folder: the reason and the way out must fit, and the button comes back.
export const pathConflict = defineFixture({
  setup: () => {
    Object.assign(window.api.runtimeEnvironments, {
      managedOrcad: {
        previewDeltaMove: async () => ({
          sshTargetId: target.id,
          environmentId: 'env-1',
          added: [{ kind: 'repository', id: 'new', label: 'docs' }],
          notReflected: { edited: [], removed: [] },
          blockers: []
        }),
        moveDelta: async () => ({
          outcome: 'refused',
          code: 'orcad_delta_refused_by_server',
          reason: 'orcad_migration_repository_path_conflict',
          conflictPath: '/home/dev/projects/documentation-site/docs'
        })
      }
    })
  },
  render: previewFailed.render,
  interact: async () => {
    clickDialogConfirm()
    await expectHostErrorWraps()
  }
})

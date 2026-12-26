import { defineFixture } from '../../component-fixtures/component-fixture'
import { CreateFromPicker } from './CreateFromPicker'
import {
  wslDistroStoppedMessage,
  wslDistroUnverifiableMessage
} from '../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'

const repo = {
  id: 'branch-snapshot-fixture',
  path: '/repo',
  displayName: 'Orca',
  badgeColor: '',
  addedAt: 0
}

function renderPicker(repoId: string) {
  return (
    <div className="min-h-72 p-4">
      <CreateFromPicker
        repoId={repoId}
        repoMap={new Map([[repoId, { ...repo, id: repoId }]])}
        worktrees={[]}
        value=""
        onValueChange={() => {}}
      />
    </div>
  )
}

export const collidingBranches = defineFixture({
  width: 380,
  setup: () => {
    window.api.repos.getBaseRefDefault = async () => ({
      defaultBaseRef: 'origin/main',
      remoteCount: 1
    })
    window.api.repos.searchBaseRefs = async () => [
      'refs/heads/origin/main',
      'refs/remotes/origin/main',
      'refs/heads/feature/a-long-branch-name-for-review'
    ]
  },
  render: () => renderPicker(repo.id),
  interact: async (frame) => {
    frame.querySelector<HTMLButtonElement>('button[role="combobox"]')?.click()
    await new Promise<void>((resolve, reject) => {
      if (document.querySelectorAll('[cmdk-item]').length >= 3) {
        return resolve()
      }
      const timeout = setTimeout(() => {
        observer.disconnect()
        reject(new Error('Branch fixture did not load'))
      }, 5000)
      const observer = new MutationObserver(() => {
        if (document.querySelectorAll('[cmdk-item]').length >= 3) {
          observer.disconnect()
          clearTimeout(timeout)
          resolve()
        }
      })
      observer.observe(document.body, { childList: true, subtree: true })
    })
  }
})

function refusedByWsl(state: 'stopped' | 'unverifiable', message: string) {
  return defineFixture({
    width: 380,
    setup: () => {
      window.api.repos.getBaseRefDefault = async () => ({
        defaultBaseRef: null,
        remoteCount: 0,
        refusedWslDistro: 'Ubuntu-24.04',
        refusedWslDistroState: state
      })
      window.api.repos.searchBaseRefs = async () => {
        throw new Error(message)
      }
    },
    // Its own repo id, so no other fixture's last-known refs show.
    render: () => renderPicker(`wsl-${state}-fixture`),
    interact: async (frame) => {
      frame.querySelector<HTMLButtonElement>('button[role="combobox"]')?.click()
      await new Promise((resolve) => setTimeout(resolve, 600))
    }
  })
}

export const wslStopped = refusedByWsl('stopped', wslDistroStoppedMessage('Ubuntu-24.04'))
export const wslUnverifiable = refusedByWsl(
  'unverifiable',
  wslDistroUnverifiableMessage('Ubuntu-24.04')
)

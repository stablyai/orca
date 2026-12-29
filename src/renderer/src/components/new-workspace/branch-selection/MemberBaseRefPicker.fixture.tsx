import { defineFixture } from '@/component-fixtures/component-fixture'
import { wslDistroStoppedMessage } from '#shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import type { ProjectMember } from '#shared/project/project-types'
import { MemberBaseRefPicker } from './MemberBaseRefPicker'

const apiMember: ProjectMember = {
  id: 'member-api',
  displayName: 'api',
  kind: 'git',
  sourcePath: '/workspace/api'
}

const webMember: ProjectMember = {
  id: 'member-web',
  displayName: 'web',
  kind: 'git',
  sourcePath: '/workspace/web',
  defaultRemote: 'origin',
  defaultBaseBranch: 'main'
}

function waitForCommandItems(minCount: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (document.querySelectorAll('[cmdk-item]').length >= minCount) {
      resolve()
      return
    }
    const timeout = setTimeout(() => {
      observer.disconnect()
      reject(new Error('Member branch fixture did not load'))
    }, 5000)
    const observer = new MutationObserver(() => {
      if (document.querySelectorAll('[cmdk-item]').length >= minCount) {
        observer.disconnect()
        clearTimeout(timeout)
        resolve()
      }
    })
    observer.observe(document.body, { childList: true, subtree: true })
  })
}

function stubProjectsApi(overrides: {
  getMemberBaseRefDefault?: typeof window.api.projects.getMemberBaseRefDefault
  searchMemberBaseRefDetails?: typeof window.api.projects.searchMemberBaseRefDetails
}): void {
  Object.defineProperty(window.api, 'projects', {
    configurable: true,
    writable: true,
    value: {
      ...window.api.projects,
      ...overrides
    }
  })
}

export const defaultAndBranches = defineFixture({
  width: 420,
  setup: () => {
    stubProjectsApi({
      getMemberBaseRefDefault: async () => ({
        defaultBaseRef: 'origin/main',
        remoteCount: 1
      }),
      searchMemberBaseRefDetails: async () => [
        { refName: 'refs/remotes/origin/main', localBranchName: 'main' },
        { refName: 'refs/remotes/origin/release/2.5', localBranchName: 'release/2.5' },
        { refName: 'refs/heads/feature/search-picker', localBranchName: 'feature/search-picker' }
      ]
    })
  },
  render: () => (
    <div className="min-h-72 space-y-2 p-4">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-xs font-medium">api</span>
        <MemberBaseRefPicker
          projectId="proj-fixture"
          member={apiMember}
          executionHostId="local"
          isAnchor
          value=""
          onValueChange={() => {}}
        />
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-xs font-medium">web</span>
        <MemberBaseRefPicker
          projectId="proj-fixture"
          member={webMember}
          executionHostId="local"
          value="refs/remotes/origin/release/2.5"
          onValueChange={() => {}}
        />
      </div>
    </div>
  ),
  interact: async (frame) => {
    frame.querySelector<HTMLButtonElement>('button[role="combobox"]')?.click()
    await waitForCommandItems(3)
  }
})

export const wslStopped = defineFixture({
  width: 420,
  setup: () => {
    stubProjectsApi({
      getMemberBaseRefDefault: async () => ({
        defaultBaseRef: null,
        remoteCount: 0,
        refusedWslDistro: 'Ubuntu-24.04',
        refusedWslDistroState: 'stopped'
      }),
      searchMemberBaseRefDetails: async () => {
        throw new Error(wslDistroStoppedMessage('Ubuntu-24.04'))
      }
    })
  },
  render: () => (
    <div className="min-h-60 p-4">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-xs font-medium">api</span>
        <MemberBaseRefPicker
          projectId="proj-wsl-fixture"
          member={apiMember}
          executionHostId="local"
          isAnchor
          value=""
          onValueChange={() => {}}
        />
      </div>
    </div>
  ),
  interact: async (frame) => {
    frame.querySelector<HTMLButtonElement>('button[role="combobox"]')?.click()
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
})

export const sshFallbackInput = defineFixture({
  width: 420,
  render: () => (
    <div className="p-4">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-xs font-medium">web</span>
        <MemberBaseRefPicker
          projectId="proj-ssh-fixture"
          member={webMember}
          executionHostId="ssh:prod"
          value=""
          onValueChange={() => {}}
        />
      </div>
    </div>
  )
})

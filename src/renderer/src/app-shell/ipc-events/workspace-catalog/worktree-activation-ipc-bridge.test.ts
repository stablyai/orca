import { expect, it, vi } from 'vitest'
import { takeRecentWorkspaceSwitchWake } from '@/lib/workspace/activation/workspace-switch-user-act'
import type { UiActivateWorktreePayload } from '../../../../../preload/api/window-ui/ui-activate-worktree-payload'
import { registerWorktreeActivationIpcBridge } from './worktree-activation-ipc-bridge'

it("counts a notification click as the user's pick before the worktree fetch ends", () => {
  let send!: (request: UiActivateWorktreePayload) => void
  vi.stubGlobal('window', {
    api: {
      ui: {
        onActivateWorktree: (listener: typeof send) => {
          send = listener
          return () => {}
        }
      }
    }
  })
  registerWorktreeActivationIpcBridge([], {
    worktreeChangeRefreshQueue: { enqueue: () => {}, dispose: () => {} },
    activateNotifiedWorktree: () => new Promise(() => {})
  })

  send({ repoId: 'repo', worktreeId: 'repo::/clicked', openedByUser: true })
  send({ repoId: 'repo', worktreeId: 'repo::/created' })

  expect(takeRecentWorkspaceSwitchWake('repo::/clicked', 'x')).toBe(true)
  expect(takeRecentWorkspaceSwitchWake('repo::/created', 'x')).toBe(false)
  vi.unstubAllGlobals()
})

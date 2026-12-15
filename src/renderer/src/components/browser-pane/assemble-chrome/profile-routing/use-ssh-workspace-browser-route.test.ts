import { expect, it } from 'vitest'
import { sshWorkspaceBrowserRouteErrorState } from './use-ssh-workspace-browser-route'

it("shows an unrecognised SSH route failure without Electron's IPC wrapper", () => {
  const state = sshWorkspaceBrowserRouteErrorState(
    new Error(
      "Error invoking remote method 'browser:prepareSshWorkspacePartition': Error: SSH connection reset"
    )
  )

  expect(state).toEqual({ kind: 'error', errorKind: 'unknown', message: 'SSH connection reset' })
})

it('still classifies a wrapped browser_local_route code', () => {
  const state = sshWorkspaceBrowserRouteErrorState(
    new Error(
      "Error invoking remote method 'browser:prepareSshWorkspacePartition': Error: browser_local_route_forwarding_blocked"
    )
  )

  expect(state.errorKind).toBe('forwarding-blocked')
})

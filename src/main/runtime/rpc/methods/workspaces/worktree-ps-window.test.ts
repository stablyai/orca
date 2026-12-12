import { expect, it, afterEach } from 'vitest'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import { setRuntimeDesktopSurface } from '../../../construction/runtime-desktop-surface'
import { partialRuntimeStore } from '../../../construction/test-context/runtime-store-partial-fixture'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { WORKTREE_CATALOG_METHODS } from './worktree-catalog-methods'

afterEach(() => setRuntimeDesktopSurface(null))

it('keeps a paired workspace visible only to the local CLI, even outside the host list', async () => {
  const session = getDefaultWorkspaceSession()
  session.activeWorkspaceExecutionHostId = 'runtime:devbox'
  session.activeWorkspaceKey = 'worktree:repo::/project'
  const runtime = new OrcaRuntimeService(
    partialRuntimeStore({ getWorkspaceSession: () => session })
  )
  setRuntimeDesktopSurface({
    showNotification: () => false,
    hasWindow: (id) => id === 7,
    hasLiveRenderer: () => true,
    sendToWindow: () => false,
    requestRenderer: () => Promise.reject(new Error('unexpected renderer request'))
  })
  const ps = WORKTREE_CATALOG_METHODS.find((method) => method.name === 'worktree.ps')!
  const local = () => ps.handler({}, { runtime, caller: { kind: 'local-cli' } })
  expect(await local()).not.toHaveProperty('shownWorkspace')
  runtime.attachWindow(7)
  runtime.markGraphReady(7)
  expect(await local()).toMatchObject({
    shownWorkspace: { hostId: 'runtime:devbox', worktreeId: 'repo::/project' }
  })
  expect(
    await ps.handler({}, { runtime, caller: { kind: 'paired-device', deviceId: 'peer' } })
  ).not.toHaveProperty('shownWorkspace')
})

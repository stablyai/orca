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

it('reports live window selection across entering and leaving a teammate view while persistence keeps the return target', async () => {
  const session = getDefaultWorkspaceSession()
  session.activeWorkspaceExecutionHostId = 'local'
  session.activeWorkspaceKey = 'worktree:repo::/owner-a'
  session.activeWorktreeId = 'repo::/owner-a'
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

  runtime.attachWindow(7)
  await runtime.syncWindowGraph(7, {
    tabs: [],
    leaves: [],
    rendererGeneration: 'gen-1',
    shownWorkspace: { hostId: 'local', worktreeId: 'repo::/owner-a' }
  })
  expect(await local()).toMatchObject({
    shownWorkspace: { hostId: 'local', worktreeId: 'repo::/owner-a' }
  })

  // Enter teammate view B: persisted session still stores owner workspace A as the return target.
  await runtime.syncWindowGraph(7, {
    tabs: [],
    leaves: [],
    rendererGeneration: 'gen-1',
    shownWorkspace: {
      hostId: 'runtime:teammate-view%3Aperson%3Af1%3Aivy%3Aacct-maya',
      worktreeId: 'person:f1:ivy:acct-maya'
    }
  })
  expect(await local()).toMatchObject({
    shownWorkspace: {
      hostId: 'runtime:teammate-view%3Aperson%3Af1%3Aivy%3Aacct-maya',
      worktreeId: 'person:f1:ivy:acct-maya'
    }
  })
  expect(session.activeWorkspaceKey).toBe('worktree:repo::/owner-a')

  // Leave teammate view back to owner workspace A, then switch to a paired selection and start screen.
  await runtime.syncWindowGraph(7, {
    tabs: [],
    leaves: [],
    rendererGeneration: 'gen-1',
    shownWorkspace: { hostId: 'local', worktreeId: 'repo::/owner-a' }
  })
  expect(await local()).toMatchObject({
    shownWorkspace: { hostId: 'local', worktreeId: 'repo::/owner-a' }
  })

  await runtime.syncWindowGraph(7, {
    tabs: [],
    leaves: [],
    rendererGeneration: 'gen-1',
    shownWorkspace: { hostId: 'runtime:devbox', worktreeId: 'repo::/paired-b' }
  })
  expect(await local()).toMatchObject({
    shownWorkspace: { hostId: 'runtime:devbox', worktreeId: 'repo::/paired-b' }
  })

  await runtime.syncWindowGraph(7, {
    tabs: [],
    leaves: [],
    rendererGeneration: 'gen-1',
    shownWorkspace: null
  })
  expect(await local()).toMatchObject({ shownWorkspace: null })

  runtime.markGraphUnavailable(7)
  expect(await local()).not.toHaveProperty('shownWorkspace')
})

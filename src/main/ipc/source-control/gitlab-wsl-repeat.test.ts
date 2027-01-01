import { expect, it, vi } from 'vitest'
import type { IpcMainInvokeEvent } from 'electron'
import type { Repo } from '#shared/repository/repo-types'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { Store } from '../../persistence/loading-store/store'

const mocks = vi.hoisted(() => ({
  getJobTrace: vi.fn(async () => ({ ok: true as const, trace: 'ok' })),
  getWorkItemDetails: vi.fn(async () => null)
}))

vi.mock('../../wsl/filesystem/wsl-path-blocked-distro', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  blockedWslDistroForPath: async (path: string) =>
    path === STOPPED_REPO ? { distro: 'Ubuntu', state: 'stopped' } : null
}))
vi.mock('../../gitlab/pipelines/pipeline-job-mutations', () => ({
  getJobTrace: mocks.getJobTrace,
  retryJob: vi.fn()
}))
vi.mock('../../gitlab/work-items/work-item-details', () => ({
  getWorkItemDetails: mocks.getWorkItemDetails
}))

import { withoutWslWake } from '../../backend-desktop/backend-supervisor-state'
import { isRepeatableRead } from '../runtime-client/backend-repeatable-reads'
import { registerGitLabCiJobHandlers } from './gitlab-ci-job-handlers'
import { registerGitLabWorkItemHandlers } from './gitlab-work-item-handlers'

const STOPPED_REPO = '\\\\wsl.localhost\\Ubuntu\\home\\sample'
const REPO: Repo = {
  id: 'repo-gl',
  path: STOPPED_REPO,
  displayName: 'sample',
  badgeColor: '#000000',
  addedAt: 0
}
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these handlers ignore the event.
const EVENT = {} as IpcMainInvokeEvent

function repeatArg(arg: object): unknown {
  const result = withoutWslWake({ args: [arg] })
  if (!result || typeof result !== 'object' || !('args' in result) || !Array.isArray(result.args)) {
    throw new Error('Expected args array')
  }
  return result.args[0]
}

it('repeated GitLab job log and item details refuse a stopped WSL distro while normal calls run', async () => {
  const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>()
  const ipc: IpcHandleRegistrar = {
    handle: (channel, listener) => void handlers.set(channel, listener)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these handlers read only repos and settings.
  const store = {
    getRepo: (id: string) => (id === REPO.id ? REPO : undefined),
    getRepos: () => [REPO],
    getSettings: () => ({})
  } as unknown as Store
  registerGitLabCiJobHandlers(store, ipc)
  registerGitLabWorkItemHandlers(store, ipc)

  const traceClick = { repoPath: STOPPED_REPO, repoId: REPO.id, jobId: 701 }
  const detailClick = { repoPath: STOPPED_REPO, repoId: REPO.id, iid: 7, type: 'mr' as const }
  const repeatedTrace = repeatArg(traceClick)
  const repeatedDetail = repeatArg(detailClick)

  expect(traceClick).toEqual({ repoPath: STOPPED_REPO, repoId: REPO.id, jobId: 701 })
  expect(repeatedTrace).toEqual({ ...traceClick, wakeWslDistro: false })
  expect(repeatedDetail).toEqual({ ...detailClick, wakeWslDistro: false })
  expect(isRepeatableRead('gitlab:jobTrace', [traceClick])).toBe(true)
  expect(isRepeatableRead('gitlab:workItemDetails', [detailClick])).toBe(true)
  expect(isRepeatableRead('gitlab:workItemByPath', [traceClick])).toBe(false)

  await expect(handlers.get('gitlab:jobTrace')!(EVENT, repeatedTrace)).rejects.toThrow('Ubuntu')
  await expect(handlers.get('gitlab:workItemDetails')!(EVENT, repeatedDetail)).rejects.toThrow(
    'Ubuntu'
  )
  expect(mocks.getJobTrace).not.toHaveBeenCalled()
  expect(mocks.getWorkItemDetails).not.toHaveBeenCalled()

  // Unrepeated / normal-mode calls carry no wakeWslDistro: false and take the existing path.
  await expect(handlers.get('gitlab:jobTrace')!(EVENT, traceClick)).resolves.toEqual({
    ok: true,
    trace: 'ok'
  })
  await expect(handlers.get('gitlab:workItemDetails')!(EVENT, detailClick)).resolves.toBeNull()
  expect(mocks.getJobTrace).toHaveBeenCalledTimes(1)
  expect(mocks.getWorkItemDetails).toHaveBeenCalledTimes(1)
})

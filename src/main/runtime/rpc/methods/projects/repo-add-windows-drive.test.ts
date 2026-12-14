import { describe, expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { RpcDispatcher } from '../../dispatcher'
import { REPO_METHODS } from './repo'

function dispatcherWith(addRepo: ReturnType<typeof vi.fn>) {
  const runtime = { addRepo, getRuntimeId: () => 'runtime-test' }
  return new RpcDispatcher({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: repo.add reaches only addRepo for a folder row.
    runtime: runtime as unknown as OrcaRuntimeService,
    methods: REPO_METHODS
  })
}

describe('repo.add allowWindowsDrive on the wire', () => {
  const folder = { id: 'r1', path: '/mnt/c/src/app', kind: 'folder', displayName: 'app' }

  it('hands the explicit flag to the registration', async () => {
    const addRepo = vi.fn(async () => folder)
    const response = await dispatcherWith(addRepo).dispatch({
      id: 'add',
      authToken: 'test',
      method: 'repo.add',
      params: { path: folder.path, kind: 'folder', allowWindowsDrive: true }
    })
    expect(response).toMatchObject({ ok: true })
    expect(addRepo).toHaveBeenCalledWith(folder.path, 'folder', undefined, undefined, {
      allowWindowsDrive: true
    })
  })

  it('sends no exemption when the caller did not ask for one', async () => {
    const addRepo = vi.fn(async () => folder)
    await dispatcherWith(addRepo).dispatch({
      id: 'add',
      authToken: 'test',
      method: 'repo.add',
      params: { path: folder.path, kind: 'folder' }
    })
    expect(addRepo).toHaveBeenCalledWith(folder.path, 'folder', undefined, undefined, undefined)
  })
})

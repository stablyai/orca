import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { simulateWslHostDrive } from '../../../terminal/launch/wsl-host-drive-test-harness'
import { RpcDispatcher } from '../../dispatcher'
import { PROJECT_RUNTIME_METHODS } from './project-runtime-rpc-methods'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  const { wslHostDriveMountInfo } =
    await import('../../../terminal/launch/wsl-host-drive-test-harness')
  const readFile = (...args: Parameters<typeof actual.readFile>) =>
    args[0] === '/proc/self/mountinfo'
      ? Promise.resolve(wslHostDriveMountInfo.text)
      : actual.readFile(...args)
  return { ...actual, default: { ...actual, readFile }, readFile }
})

describe('project.update members on a WSL host', () => {
  let sandbox: string
  let restore: () => void
  beforeEach(async () => {
    sandbox = await realpath(await mkdtemp(join(tmpdir(), 'orca-drive-members-')))
    await mkdir(join(sandbox, 'mnt-c', 'api'), { recursive: true })
    restore = simulateWslHostDrive(join(sandbox, 'mnt-c'))
  })
  afterEach(async () => {
    restore()
    await rm(sandbox, { recursive: true, force: true })
  })

  const update = async (kind: 'git' | 'folder', source: 'path' | 'repo' = 'path') => {
    const updateProject = vi.fn(() => ({ id: 'p' }))
    const drivePath = join(sandbox, 'mnt-c', 'api')
    const store = {
      getRepo: (id: string) => (id === 'drive-repo' ? { path: drivePath } : undefined)
    }
    const dispatcher = new RpcDispatcher({
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: project.update reaches only updateProject.
      runtime: {
        updateProject,
        requireStore: () => store,
        getRuntimeId: () => 'runtime-test'
      } as unknown as OrcaRuntimeService,
      methods: PROJECT_RUNTIME_METHODS
    })
    const response = await dispatcher.dispatch(
      {
        id: 'update',
        authToken: 'test',
        method: 'project.update',
        params: {
          projectId: 'p',
          updates: {
            members: [
              source === 'path'
                ? { id: 'm', displayName: 'api', kind, sourcePath: drivePath }
                : { id: 'm', displayName: 'api', kind, repoId: 'drive-repo' }
            ]
          }
        }
      },
      { caller: { kind: 'desktop' } }
    )
    return { response, updateProject }
  }

  it('refuses a Git member sourced from the Windows drive before writing', async () => {
    const { response, updateProject } = await update('git')
    expect(response).toMatchObject({ ok: false })
    expect(updateProject).not.toHaveBeenCalled()
  })

  it('refuses a Git member that names the drive folder only by its linked repo', async () => {
    const { response, updateProject } = await update('git', 'repo')
    expect(response).toMatchObject({ ok: false })
    expect(updateProject).not.toHaveBeenCalled()
  })

  it('keeps a folder member there', async () => {
    const { response, updateProject } = await update('folder')
    expect(response).toMatchObject({ ok: true })
    expect(updateProject).toHaveBeenCalledTimes(1)
  })
})

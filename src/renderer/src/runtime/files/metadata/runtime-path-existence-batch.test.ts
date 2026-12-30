import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { FilePathsExist } from '#shared/rpc-contract/filesystem/files-params'
import { composeWorktreeId } from '#shared/worktree/id'
import type { PreloadApi } from '../../../../../preload/api-types'
import { clearRuntimeCompatibilityCache } from '../../rpc/compatibility/runtime-compatibility-cache'
import { createCompatibleRuntimeStatusResponse } from '../../rpc/testing/runtime-compatibility-test-fixture'
import { runtimePathsExist } from './runtime-path-existence-batch'

it('keeps interleaved workspace and scratch results when scratch roots fail', async () => {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'orca-path-existence-')))
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const environmentId = 'mixed-root-host'
  const workspace = join(dir, 'app')
  const worktreeId = composeWorktreeId('project', workspace)
  const scratch = join(dir, 'state', 'chat-scratch', '0123456789abcdef0123456789abcdef')
  const unavailableScratch = join(dir, 'state', 'chat-scratch', 'fedcba9876543210fedcba9876543210')
  const timedOutScratch = join(dir, 'state', 'chat-scratch', '11111111111111111111111111111111')
  const refusedScratch = join(dir, 'state', 'chat-scratch', '22222222222222222222222222222222')
  try {
    await mkdir(workspace)
    await mkdir(scratch, { recursive: true })
    await writeFile(join(workspace, 'README.md'), '# App')
    await writeFile(join(scratch, 'chart.html'), '<p>Chart</p>')

    const roots = new Map([
      [`id:${worktreeId}`, workspace],
      [`path:${scratch}`, scratch]
    ])
    const _meta = { runtimeId: environmentId }
    const call: PreloadApi['runtimeEnvironments']['call'] = async ({ method, params }) => {
      if (method === 'status.get') {
        return createCompatibleRuntimeStatusResponse(environmentId)
      }
      if (method !== 'files.pathsExist') {
        throw new Error(`Unexpected runtime method: ${method}`)
      }
      const { worktree, relativePaths } = FilePathsExist.parse(params)
      if (worktree === `path:${timedOutScratch}`) {
        return {
          id: method,
          ok: false,
          error: {
            code: 'runtime_timeout',
            message: 'Timed out waiting for the remote Orca runtime to respond.'
          },
          _meta
        }
      }
      // A teammate limited to the agent's own folder is refused every other root.
      if (worktree === `path:${refusedScratch}`) {
        return {
          id: method,
          ok: false,
          error: { code: 'not_found', message: 'path_not_found' },
          _meta
        }
      }
      const root = roots.get(worktree)
      if (!root) {
        return {
          id: method,
          ok: false,
          error: { code: 'selector_not_found', message: 'selector_not_found' },
          _meta
        }
      }
      return {
        id: method,
        ok: true,
        result: relativePaths.map((path) => ({ exists: existsSync(join(root, path)) })),
        _meta
      }
    }
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { api: { runtimeEnvironments: { call } } }
    })

    const results = runtimePathsExist(
      {
        target: { kind: 'environment', environmentId },
        worktreeId,
        worktreePath: workspace
      },
      [
        join(workspace, 'chart.html'),
        join(timedOutScratch, 'chart.html'),
        join(scratch, 'chart.html'),
        join(workspace, 'README.md'),
        join(scratch, 'README.md'),
        join(unavailableScratch, 'chart.html'),
        join(refusedScratch, 'chart.html')
      ],
      undefined,
      { codedAbsenceOnly: true }
    )

    await expect(results).resolves.toEqual([
      { exists: false },
      { error: 'unverifiable' },
      { exists: true },
      { exists: true },
      { exists: false },
      { error: 'unverifiable' },
      { error: 'unverifiable' }
    ])
  } finally {
    clearRuntimeCompatibilityCache(environmentId)
    if (originalWindow) {
      Object.defineProperty(globalThis, 'window', originalWindow)
    } else {
      Reflect.deleteProperty(globalThis, 'window')
    }
    await rm(dir, { recursive: true, force: true })
  }
})

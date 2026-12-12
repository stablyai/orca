import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OFFLINE_GIT_ENV } from '../../git/command-runner/git-environment/git-process-env'
import { gitExecFileAsync, gitExecFileAsyncBuffer } from '../../git/command-runner/git-exec-file'
import { checkoutPluginGitSource } from './plugin-git-repository'

vi.mock('../../git/command-runner/git-exec-file', { spy: true })

describe('checkoutPluginGitSource', () => {
  const COMMIT = 'a'.repeat(40)
  let root: string

  afterEach(async () => {
    vi.mocked(gitExecFileAsync).mockReset()
    vi.mocked(gitExecFileAsyncBuffer).mockReset()
    await rm(root, { recursive: true, force: true })
  })

  it.each([
    ['a nested plugin over HTTPS', 'plugins/panel', 'https://example.test/repo.git', true],
    ['a nested plugin rewritten to SSH', 'plugins/panel', 'ssh://example.test/repo.git', false],
    ['a root plugin', undefined, 'https://example.test/repo.git', false]
  ] as const)('downloads blobless only for %s', async (_name, path, resolved, blobless) => {
    vi.mocked(gitExecFileAsync).mockImplementation(async (args) => ({
      stdout: args.includes('--get-url')
        ? resolved
        : args.includes('version')
          ? 'git version 2.47.0'
          : args.includes('rev-parse')
            ? COMMIT
            : '',
      stderr: ''
    }))
    vi.mocked(gitExecFileAsyncBuffer).mockResolvedValue({ stdout: Buffer.alloc(0) })
    root = await mkdtemp(join(tmpdir(), 'orca-plugin-checkout-test-'))

    await checkoutPluginGitSource({
      url: 'https://example.test/repo.git',
      ref: '',
      ...(path ? { path } : {}),
      destination: join(root, 'destination'),
      workingDirectory: root
    })

    const clone = vi.mocked(gitExecFileAsync).mock.calls.find(([args]) => args.includes('clone'))
    expect(clone?.[0].includes('--filter=blob:none')).toBe(blobless)
    const treeReads = vi
      .mocked(gitExecFileAsyncBuffer)
      .mock.calls.filter(([args]) => args.includes('ls-tree'))
    expect(treeReads.length).toBeGreaterThan(0)
    for (const [, options] of treeReads) {
      expect(options?.env).toMatchObject(OFFLINE_GIT_ENV)
    }
  })
})

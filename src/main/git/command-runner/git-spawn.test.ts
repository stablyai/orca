import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  acquireGitAdmission: vi.fn(),
  resolveGitCommandAsync: vi.fn(),
  spawnNativeProcess: vi.fn()
}))

vi.mock('./admission/git-subprocess-admission', () => ({
  acquireGitAdmission: mocks.acquireGitAdmission
}))
vi.mock('./host-routing/git-command-resolution', () => ({
  resolveGitCommand: vi.fn(),
  resolveGitCommandAsync: mocks.resolveGitCommandAsync
}))
vi.mock('@orca/process-host/native-process-spawn', () => ({
  spawnNativeProcess: mocks.spawnNativeProcess
}))

import { withGitAdmission } from './git-spawn'

afterEach(() => vi.clearAllMocks())

describe('withGitAdmission default async resolution', () => {
  it('resolves git before acquiring admission and aborts without spawning if cancelled mid-lookup', async () => {
    const ac = new AbortController()
    let releaseLookup!: () => void
    mocks.resolveGitCommandAsync.mockImplementation(
      () =>
        new Promise((resolve) => {
          releaseLookup = () =>
            resolve({
              binary: 'C:\\Git\\git.exe',
              args: ['status'],
              cwd: 'C:\\repo',
              wsl: null,
              wslMode: null
            })
        })
    )
    const pending = withGitAdmission(['status'], { cwd: 'C:\\repo', signal: ac.signal })
    await Promise.resolve()
    expect(mocks.acquireGitAdmission).not.toHaveBeenCalled()

    ac.abort()
    releaseLookup()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
    expect(mocks.acquireGitAdmission).not.toHaveBeenCalled()
    expect(mocks.spawnNativeProcess).not.toHaveBeenCalled()
  })
})

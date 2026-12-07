import { win32 } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  publish: vi.fn(async () => undefined),
  restore: vi.fn(async () => undefined),
  entryExists: vi.fn(async () => true)
}))

vi.mock('../../agent-hooks/installation/scripts/windows-native-hook-publish', () => ({
  publishBundledWindowsNativeHookExecutable: mocks.publish
}))
vi.mock('../../agent-hooks/installation/scripts/managed-hook-script-refresh', () => ({
  restoreManagedScript: mocks.restore,
  scriptStillExists: mocks.entryExists
}))

import { refreshWindowsClaudeHookFiles } from './windows-hook-files'

const entryPath = win32.join('C:\\Users\\dev', '.orca', 'agent-hooks', 'claude-hook.cmd')

describe('refreshWindowsClaudeHookFiles', () => {
  beforeEach(() => vi.clearAllMocks())

  // Exec-form entries launch the exe directly, so a deleted or quarantined copy fails every event.
  it('restores a missing hook exe while the managed entry survives', async () => {
    mocks.entryExists.mockResolvedValueOnce(true)

    await refreshWindowsClaudeHookFiles(entryPath, 'payload')

    expect(mocks.publish).toHaveBeenCalledWith(expect.stringMatching(/orca-agent-hook\.exe$/), {
      createMissing: true
    })
    expect(mocks.restore).toHaveBeenCalledTimes(2)
  })

  it('creates nothing when Orca never installed the entry', async () => {
    mocks.entryExists.mockResolvedValueOnce(false)

    await refreshWindowsClaudeHookFiles(entryPath, 'payload')

    expect(mocks.publish).toHaveBeenCalledWith(expect.any(String), { createMissing: false })
    expect(mocks.restore).not.toHaveBeenCalled()
  })
})

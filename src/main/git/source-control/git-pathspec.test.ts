import type * as WindowsPathExecutableModule from '@orca/process-host/windows-path-executable'
import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  resolveWindowsPathExecutable: vi.fn()
}))

vi.mock('@orca/process-host/windows-path-executable', async (importOriginal) => {
  const actual = await importOriginal<typeof WindowsPathExecutableModule>()
  return {
    ...actual,
    resolveWindowsPathExecutable: mocks.resolveWindowsPathExecutable
  }
})

import { bulkPathspecCommands } from './git-pathspec'

describe('bulkPathspecCommands', () => {
  const originalPlatform = process.platform

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: originalPlatform })
    vi.clearAllMocks()
  })

  it('estimates command-line length on win32 with zero Windows PATH filesystem probes', () => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
    const longSegment = 'a'.repeat(500)
    const files = Array.from({ length: 80 }, (_, index) => `dir/${index}/${longSegment}.txt`)

    const commands = bulkPathspecCommands(['add', '--'], files, 'C:\\work\\repo', {})

    expect(mocks.resolveWindowsPathExecutable).not.toHaveBeenCalled()
    expect(commands.length).toBeGreaterThan(1)
    expect(commands.flatMap((cmd) => cmd.slice(2))).toHaveLength(files.length)
  })
})

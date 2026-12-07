import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GhExecutableAbsenceBatch } from './gh-executable-absence-batch'
import { resolveCommand } from '../host-routing/wsl-command-resolution'

const mocks = vi.hoisted(() => ({
  isCommandOnLocalPath: vi.fn<() => Promise<boolean>>(async () => false),
  resolveSelectedLocalCommand: vi.fn<() => Promise<string>>(async () => 'gh')
}))

vi.mock('../../../ipc/command-path/command-path-resolver', () => ({
  isCommandOnLocalPath: mocks.isCommandOnLocalPath,
  resolveSelectedLocalCommand: mocks.resolveSelectedLocalCommand
}))

const originalPlatform = process.platform
let tempDir: string | null = null

afterEach(() => {
  Object.defineProperty(process, 'platform', { value: originalPlatform })
  vi.clearAllMocks()
  if (tempDir) {
    rmSync(tempDir, { recursive: true, force: true })
    tempDir = null
  }
})

describe('GhExecutableAbsenceBatch on win32', () => {
  it('suppresses repeated gh spawns when resolveCommand resolves missing gh to System32\\gh and clears on success', async () => {
    tempDir = mkdtempSync(path.join(tmpdir(), 'orca-gh-absence-'))
    Object.defineProperty(process, 'platform', { value: 'win32' })
    const env: NodeJS.ProcessEnv = {
      PATH: 'C:\\Program Files\\Git\\cmd',
      SystemRoot: 'C:\\Windows',
      PATHEXT: '.COM;.EXE;.BAT;.CMD'
    }
    const resolvedMissing = resolveCommand('gh', ['repo', 'view'], tempDir, undefined, { env })
    expect(resolvedMissing.binary).toBe('C:\\Windows\\System32\\gh')
    expect(resolvedMissing.command).toBe('gh')

    const missingError = Object.assign(new Error('spawn C:\\Windows\\System32\\gh ENOENT'), {
      code: 'ENOENT'
    })
    const batch = new GhExecutableAbsenceBatch()
    try {
      await batch.run(async () => {
        await GhExecutableAbsenceBatch.recordMissing(resolvedMissing, env, missingError)
        const availability = GhExecutableAbsenceBatch.assertAvailable(resolvedMissing, env)
        expect(availability).not.toBeNull()
        await expect(availability).rejects.toBe(missingError)

        // Recording success with a resolved gh.exe binary clears the batch for the same logical command.
        GhExecutableAbsenceBatch.recordSuccess(
          { ...resolvedMissing, binary: 'C:\\Program Files\\GitHub CLI\\gh.exe' },
          env
        )
        expect(GhExecutableAbsenceBatch.assertAvailable(resolvedMissing, env)).toBeNull()
      })
    } finally {
      batch.close()
    }
  })
})

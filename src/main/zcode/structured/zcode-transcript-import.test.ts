import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { findStructuredAgentSessionAdoptionTranscript } from '../../runtime/agent-session/ownership/structured-agent-session-adoption-transcript'
import { zcodeStorageHome } from './launch/zcode-session-storage'
import { ZCODE_TRANSCRIPT_IMPORT } from './zcode-transcript-import'

const ACCOUNT_UNAVAILABLE = 'The conversation account is not available on this host.'

function adoptZcode(
  selectedAccountHome: ReturnType<typeof zcodeStorageHome>,
  transcriptPath: string,
  workspaceCwd: string
) {
  return findStructuredAgentSessionAdoptionTranscript({
    settings: {},
    agent: 'zcode',
    transcriptImport: ZCODE_TRANSCRIPT_IMPORT,
    providerSessionId: 'zcode-session-1',
    selectedAccountHome,
    launchEnv: {},
    workspaceCwd,
    resolveTranscriptSource: () => ({ kind: 'matched', transcriptPath })
  })
}

describe('ZCODE_TRANSCRIPT_IMPORT adoption path admission', () => {
  it('admits a symlinked storage directory and rejects escaped symlinks and WSL UNC paths', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-zcode-admit-'))
    try {
      const realHome = join(root, 'dotfiles-zcode')
      const realDb = join(realHome, 'cli', 'db', 'db.sqlite')
      await mkdir(join(realHome, 'cli', 'db'), { recursive: true })
      await writeFile(realDb, '')
      const linkedHome = join(root, 'linked-zcode')
      await symlink(realHome, linkedHome, process.platform === 'win32' ? 'junction' : 'dir')

      const canonicalDb = await realpath(realDb)
      const { adoption } = await adoptZcode(zcodeStorageHome(linkedHome), canonicalDb, root)
      expect(adoption.transcriptPath).toBe(canonicalDb)

      const wslHome = '//wsl.localhost/Ubuntu/home/user/.zcode'
      const wslDb = `${wslHome}/cli/db/db.sqlite`
      await expect(adoptZcode(zcodeStorageHome(wslHome, wslDb), wslDb, root)).rejects.toThrow(
        ACCOUNT_UNAVAILABLE
      )

      const outsideDb = join(root, 'outside', 'other.sqlite')
      const escapedHome = join(root, 'escaped-zcode')
      const escapedDb = join(escapedHome, 'cli', 'db', 'db.sqlite')
      await mkdir(join(root, 'outside'), { recursive: true })
      await mkdir(join(escapedHome, 'cli', 'db'), { recursive: true })
      await writeFile(outsideDb, '')
      try {
        await symlink(outsideDb, escapedDb)
      } catch (error) {
        // Unprivileged Windows hosts without Developer Mode reject file symlinks with EPERM.
        if (
          process.platform === 'win32' &&
          error instanceof Error &&
          'code' in error &&
          error.code === 'EPERM'
        ) {
          return
        }
        throw error
      }
      await expect(adoptZcode(zcodeStorageHome(escapedHome), escapedDb, root)).rejects.toThrow(
        ACCOUNT_UNAVAILABLE
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

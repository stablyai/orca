import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { providerLaunchFolderMissing } from '../../provider-process/provider-executable-missing'
import { spawnCodexAppServerConnection } from './codex-app-server-connection'

describe.skipIf(process.platform === 'win32')('spawnCodexAppServerConnection', () => {
  it('rejects with the recorded spawn failure when the process never got a pid', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-codex-connection-'))
    try {
      await expect(
        spawnCodexAppServerConnection({
          command: process.execPath,
          args: [],
          cwd: join(root, 'gone')
        })
      ).rejects.toSatisfy(providerLaunchFolderMissing)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

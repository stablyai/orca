import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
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

  it('invokes onClose only once when close() terminates a live child', async () => {
    const onClose = vi.fn()
    const onExit = vi.fn()
    const connection = await spawnCodexAppServerConnection(
      {
        command: process.execPath,
        args: ['-e', 'setInterval(() => {}, 1000)'],
        cwd: process.cwd()
      },
      { onClose, onExit }
    )

    await connection.close()

    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onExit).toHaveBeenCalledTimes(1)
  })

  it('invokes onClose only once when close() is called after an unexpected child exit', async () => {
    const onClose = vi.fn()
    let resolveExit!: () => void
    const exited = new Promise<void>((resolve) => {
      resolveExit = resolve
    })
    const onExit = vi.fn(() => resolveExit())
    const connection = await spawnCodexAppServerConnection(
      {
        command: process.execPath,
        args: ['-e', 'process.exit(1)'],
        cwd: process.cwd()
      },
      { onClose, onExit }
    )

    await exited
    await connection.close()
    await connection.close()

    expect(onClose).toHaveBeenCalledTimes(1)
    expect(onExit).toHaveBeenCalledTimes(1)
  })
})

import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { providerLaunchFolderMissing } from '../../provider-process/provider-executable-missing'
import { spawnCodexAppServerConnection } from './codex-app-server-connection'

describe.skipIf(process.platform === 'win32')('spawnCodexAppServerConnection', () => {
  it('rejects with the recorded spawn failure when the process never got a pid', async () => {
    const root = await mkdtemp(join(tmpdir(), 'topo-codex-connection-'))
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

  it('reports the id a request is sent with', async () => {
    const connection = await spawnCodexAppServerConnection({
      command: process.execPath,
      cwd: process.cwd(),
      args: [
        '-e',
        `require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
          const { id } = JSON.parse(line)
          if (id != null) console.log(JSON.stringify({ id, result: { id } }))
        })`
      ]
    })
    try {
      const onRequestId = vi.fn()
      const result = await connection.request('probe', {}, { onRequestId })
      expect(onRequestId).toHaveBeenCalledOnce()
      expect(result).toEqual({ id: onRequestId.mock.calls[0]?.[0] })
    } finally {
      await connection.close()
    }
  })
})

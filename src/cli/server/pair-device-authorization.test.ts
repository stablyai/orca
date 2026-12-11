import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { main } from '../index'
import { addEnvironmentFromPairingCode } from '../runtime/pairing/environments'
import { encodePairingOffer } from '../../shared/remote-runtime/pairing/pairing'
import {
  closeAdmittedEnvironmentStore,
  useInlineEnvironmentStoreForCli
} from '../../shared/remote-runtime/host-store/runtime-environment-store-execution'

it('refuses pairing administration through a saved environment before opening a connection', async () => {
  const profile = mkdtempSync(join(tmpdir(), 'orca-pair-authorization-'))
  let connections = 0
  const server = createServer((socket) => {
    connections++
    socket.destroy()
  })
  const priorExitCode = process.exitCode
  const output = vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.stubEnv('ORCA_USER_DATA_PATH', profile)
  vi.stubEnv('ORCA_PAIRING_CODE', '')
  vi.stubEnv('ORCA_ENVIRONMENT', '')
  vi.stubEnv('ORCA_SESSION_TOOL_TOKEN', undefined)
  vi.stubEnv('ORCA_TERMINAL_HANDLE', undefined)
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('No TCP address')
    }
    useInlineEnvironmentStoreForCli()
    await addEnvironmentFromPairingCode(profile, {
      name: 'paired-server',
      pairingCode: encodePairingOffer({
        v: 2,
        endpoint: `ws://127.0.0.1:${address.port}`,
        deviceToken: 'test-device-token',
        publicKeyB64: Buffer.alloc(32).toString('base64'),
        scope: 'runtime'
      })
    })

    for (const command of [['devices'], ['revoke', 'test-device-id']]) {
      await main(['pair', ...command, '--environment', 'paired-server', '--json'])
      expect(process.exitCode).toBe(1)
      expect(JSON.parse(output.mock.lastCall![0])).toMatchObject({
        ok: false,
        error: { code: 'forbidden', message: expect.stringContaining('in a shell on the server') }
      })
    }
    expect(connections).toBe(0)
  } finally {
    process.exitCode = priorExitCode
    vi.unstubAllEnvs()
    output.mockRestore()
    await closeAdmittedEnvironmentStore()
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(profile, { recursive: true, force: true })
  }
})

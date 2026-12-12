import { EventEmitter } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getRuntimeMetadataPath,
  type RuntimeMetadata
} from '../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { getOfflineRuntimeAdmission } from '../status/status'
import { sendLocalRuntimeRequest } from './local-runtime-send'
import { RuntimeRestartWait } from './runtime-restart-wait'
import { RuntimeSourceFence } from './runtime-source-fence'
import { sendRequest } from './transport'

const { createConnection } = vi.hoisted(() => ({ createConnection: vi.fn() }))
vi.mock('node:net', () => ({ createConnection }))

class ErroringSocket extends EventEmitter {
  setEncoding = (): void => {}
  write = (): void => {}
  end = (): void => {}
  destroy = (): void => {}
}

function makeMetadata(endpoint: string, kind: 'unix' | 'named-pipe' = 'unix'): RuntimeMetadata {
  return {
    runtimeId: 'runtime-1',
    pid: process.pid,
    transports: [{ kind, endpoint }],
    authToken: 'token',
    startedAt: 1
  }
}

function queueSocketError(code: string): void {
  const socket = new ErroringSocket()
  createConnection.mockImplementationOnce(() => {
    queueMicrotask(() => {
      socket.emit('error', Object.assign(new Error(`connect ${code}`), { code }))
    })
    return socket
  })
}

async function withRuntimeProfile<T>(
  endpoint: string,
  run: (dir: string) => Promise<T>
): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-access-denied-'))
  try {
    await writeFile(getRuntimeMetadataPath(dir), JSON.stringify(makeMetadata(endpoint)))
    return await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

beforeEach(() => {
  createConnection.mockReset()
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('socket runtime_access_denied reporting', () => {
  it('names the blocked Unix socket endpoint from sendRequest default classification', async () => {
    const endpoint = '/run/user/1000/orca/o-123-abc.sock'
    vi.stubEnv('CODEX_SANDBOX', '')
    queueSocketError('EPERM')

    await expect(
      sendRequest(makeMetadata(endpoint), 'status.get', undefined, 1000)
    ).rejects.toMatchObject({
      code: 'runtime_access_denied',
      message: expect.stringContaining(endpoint),
      data: { systemCode: 'EPERM' }
    })
  })

  it('names the blocked Windows named pipe under CODEX_SANDBOX mode', async () => {
    const endpoint = '\\\\.\\pipe\\orca-runtime-123'
    vi.stubEnv('CODEX_SANDBOX', '1')
    queueSocketError('EACCES')

    await expect(
      sendRequest(makeMetadata(endpoint, 'named-pipe'), 'status.get', undefined, 1000)
    ).rejects.toMatchObject({
      code: 'runtime_access_denied',
      message: expect.stringMatching(/Codex sandbox.*\\\\\.\\pipe\\orca-runtime-123/),
      data: { systemCode: 'EACCES' }
    })
  })

  it('forwards the endpoint through sendLocalRuntimeRequest socket classification', async () => {
    const endpoint = '/run/user/1000/orca/o-local-send.sock'
    vi.stubEnv('CODEX_SANDBOX', '')
    queueSocketError('EPERM')

    await withRuntimeProfile(endpoint, async (dir) => {
      await expect(
        sendLocalRuntimeRequest({
          userDataPath: dir,
          fence: new RuntimeSourceFence(null, async () => {
            throw new Error('unexpected status probe')
          }),
          restartWait: new RuntimeRestartWait(dir),
          method: 'terminal.list',
          params: {},
          timeoutMs: 1000,
          envelope: {},
          recover: (error) => error
        })
      ).rejects.toMatchObject({
        code: 'runtime_access_denied',
        message: expect.stringContaining(endpoint)
      })
    })
  })

  it('forwards the endpoint through getOfflineRuntimeAdmission when the runtime PID is live', async () => {
    const endpoint = '/run/user/1000/orca/o-offline-status.sock'
    vi.stubEnv('CODEX_SANDBOX', '')
    queueSocketError('EACCES')

    await withRuntimeProfile(endpoint, async (dir) => {
      await expect(getOfflineRuntimeAdmission(dir)).rejects.toMatchObject({
        code: 'runtime_access_denied',
        message: expect.stringContaining(endpoint)
      })
    })
  })
})

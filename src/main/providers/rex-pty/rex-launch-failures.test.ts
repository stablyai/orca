import { afterEach, describe, expect, it, vi } from 'vitest'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as historyPaths from '../../pty/history/terminal-history-paths'
import * as launchGate from './rex-launch-gate'
import { createServer } from 'node:http'
import { WebSocketServer } from 'ws'
import { RexCreateNotSent } from './rex-rpc-rejection'
import { createRexLaunchPlan } from './rex-launch-plan'
import { prepareRexFreshSession } from './rex-fresh-session'

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof FsPromises>()
  return { ...actual, rm: vi.fn(actual.rm) }
})

describe.skipIf(process.platform === 'win32')('Rex launch failure boundaries', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

  it.each([
    { shell: '/bin/bash', unrelated: 'fish_history' },
    { shell: '/bin/fish', unrelated: 'HISTFILE' }
  ])(
    'rejects $shell history preparation failure despite unrelated history env',
    async ({ shell, unrelated }) => {
      const dir = await mkdtemp(join(tmpdir(), 'rex-history-failure-'))
      try {
        const blocked = join(dir, 'file')
        await writeFile(blocked, '')
        vi.spyOn(historyPaths, 'getHistoryRoot').mockReturnValue(blocked)
        vi.spyOn(console, 'warn').mockImplementation(() => {})
        vi.stubEnv('HISTFILE', undefined)
        vi.stubEnv('fish_history', undefined)
        expect(() =>
          createRexLaunchPlan(
            {
              cols: 80,
              rows: 24,
              shellOverride: shell,
              historyIsolationEnabled: true,
              worktreeId: 'fixture',
              env: { [unrelated]: 'fixture-unrelated' }
            },
            dir
          )
        ).toThrow('Rex scoped history could not be prepared')
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    }
  )

  it.each(['/bin/bash', '/bin/zsh'])('refuses unavailable %s startup wrapper', async (shell) => {
    const dir = await mkdtemp(join(tmpdir(), 'rex-wrapper-failure-'))
    try {
      const blocked = join(dir, 'file')
      await writeFile(blocked, '')
      vi.stubEnv('ORCA_USER_DATA_PATH', blocked)
      vi.stubEnv('ORCA_CODEX_ISOLATE', '1')
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      expect(() => createRexLaunchPlan({ cols: 80, rows: 24, shellOverride: shell }, dir)).toThrow(
        'Rex shell startup wrapper unavailable'
      )
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('preserves a proven-unsent create error when gate directory removal fails', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rex-gate-failure-'))
    const socketPath = join(dir, 's')
    const server = createServer()
    let wss: WebSocketServer | undefined
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject)
        server.listen(socketPath, resolve)
      })
      await chmod(socketPath, 0o600)
      wss = new WebSocketServer({ server })
      const requests: string[] = []
      wss.on('connection', (socket) => {
        socket.on('message', (raw) => {
          const message = JSON.parse(raw.toString())
          if (message.type === 'hello') {
            socket.send(JSON.stringify({ type: 'welcome', api_revision: 31 }))
          } else {
            requests.push(message.method)
            socket.send(
              JSON.stringify({
                type: 'response',
                id: message.id,
                payload: { host_id: 'fixture', instance_id: 'fixture' }
              })
            )
          }
        })
      })
      const controller = new AbortController()
      const discard = vi.fn()
      vi.spyOn(launchGate, 'prepareRexLaunchGate').mockResolvedValue({
        directory: join(dir, 'gate'),
        command: ['fixture'],
        release: vi.fn(async () => {}),
        discard
      })
      vi.mocked(rm).mockRejectedValueOnce(new Error('private filesystem error'))
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      await expect(
        prepareRexFreshSession(
          socketPath,
          { cols: 80, rows: 24, cwd: dir, shellOverride: '/bin/bash', signal: controller.signal },
          async () => Buffer.from('fixture'),
          async () => {
            controller.abort()
          }
        )
      ).rejects.toBeInstanceOf(RexCreateNotSent)
      expect(requests).toEqual(['server.status'])
      expect(discard).toHaveBeenCalledOnce()
      expect(warn).toHaveBeenCalledExactlyOnceWith('[rex] Launch gate directory cleanup failed')
    } finally {
      if (wss) {
        for (const socket of wss.clients) {
          socket.terminate()
        }
        await new Promise<void>((resolve) => wss?.close(() => resolve()))
      }
      await new Promise<void>((resolve) => server.close(() => resolve()))
      await rm(dir, { recursive: true, force: true })
    }
  })
})

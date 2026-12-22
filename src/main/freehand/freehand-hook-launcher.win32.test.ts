import { mkdtempSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { writeEndpointFile } from '../../shared/agent-hook-listener/transport/endpoint-publication'
import { removeTree } from '../../shared/file-write/windows-transient-lock-removal'
import { FreehandHookService } from './hook-service'
import { getFreehandManagedScriptPath } from './hook-settings'

describe.skipIf(process.platform !== 'win32')('Freehand Windows batch hook launcher', () => {
  const payload = JSON.stringify({
    event: 'pre_bash',
    session: '20261208-120000-win001',
    cwd: 'C:\\work\\repo!dir',
    command: 'echo a & echo !important!'
  })
  let root: string
  let server: Server
  let port: number
  let paths: (string | undefined)[]
  let requests: URLSearchParams[]
  let tokens: (string | string[] | undefined)[]

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-freehand-hook-win-'))
    vi.stubEnv('USERPROFILE', root)
    vi.stubEnv('HOME', root)
    vi.stubEnv('FREEHAND_HOME', join(root, 'freehand'))
    paths = []
    requests = []
    tokens = []
    server = createServer((request, response) => {
      const chunks: Buffer[] = []
      request.on('data', (chunk: Buffer) => chunks.push(chunk))
      request.on('end', () => {
        paths.push(request.url)
        requests.push(new URLSearchParams(Buffer.concat(chunks).toString()))
        tokens.push(request.headers['x-orca-agent-hook-token'])
        response.writeHead(204).end()
      })
    })
    const listening = Promise.withResolvers<void>()
    server.listen(0, '127.0.0.1', () => listening.resolve())
    await listening.promise
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('Expected a loopback server port')
    }
    port = address.port
  })

  afterEach(async () => {
    const closed = Promise.withResolvers<void>()
    server.close(() => closed.resolve())
    await closed.promise
    vi.unstubAllEnvs()
    await removeTree(root)
  })

  async function launch(scriptPath: string, overrides: NodeJS.ProcessEnv = {}): Promise<void> {
    const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
    const result = await runProcess({
      program: join(systemRoot, 'System32', 'cmd.exe'),
      args: ['/d', '/v:on', '/c', '@"%ORCA_TEST_HOOK%"'],
      windowsVerbatimArguments: true,
      cwd: root,
      env: {
        SystemRoot: systemRoot,
        USERPROFILE: root,
        HOME: root,
        FREEHAND_HOME: join(root, 'freehand'),
        TEMP: root,
        TMP: root,
        ORCA_TEST_HOOK: scriptPath,
        ORCA_AGENT_HOOK_PORT: String(port),
        ORCA_AGENT_HOOK_TOKEN: 'fixture-token',
        ORCA_PANE_KEY: 'fixture-pane',
        ...overrides
      },
      input: payload,
      timeoutMs: 5000,
      terminationBarrier: true
    })
    expect(result).toMatchObject({ code: 0, stdout: '', stderr: '', timedOut: false })
  }

  it('reloads endpoint from a percent-containing path and posts stdin payload to /hook/freehand with ! preserved', async () => {
    const status = await new FreehandHookService().install()
    expect(status.state).toBe('installed')
    expect(status.managedHooksPresent).toBe(true)

    const endpointDir = join(root, 'endpoint %ORCA_TEST_PATH%', 'agent-hooks')
    const endpointPath = join(endpointDir, 'endpoint.cmd')
    expect(
      writeEndpointFile(endpointDir, endpointPath, {
        port,
        token: 'refreshed-token',
        env: 'fixture',
        version: '1'
      })
    ).toBe(true)

    const worktreeId = 'C:\\folder! with !marks!'
    await launch(getFreehandManagedScriptPath(), {
      ORCA_TEST_PATH: 'expanded-wrong',
      ORCA_AGENT_HOOK_ENDPOINT: endpointPath,
      ORCA_AGENT_HOOK_PORT: '1',
      ORCA_AGENT_HOOK_TOKEN: 'stale-token',
      ORCA_WORKTREE_ID: worktreeId,
      ORCA_TAB_ID: 'fixture!tab'
    })

    expect(paths).toEqual(['/hook/freehand'])
    expect(tokens).toEqual(['refreshed-token'])
    expect(requests).toHaveLength(1)
    expect(requests[0].get('paneKey')).toBe('fixture-pane')
    expect(requests[0].get('worktreeId')).toBe(worktreeId)
    expect(requests[0].get('tabId')).toBe('fixture!tab')
    expect(requests[0].get('payload')).toBe(payload)
  })

  it('exits 0 silently without posting outside Orca panes', async () => {
    expect((await new FreehandHookService().install()).state).toBe('installed')
    await launch(getFreehandManagedScriptPath(), { ORCA_PANE_KEY: '' })
    expect(requests).toHaveLength(0)
  })
})

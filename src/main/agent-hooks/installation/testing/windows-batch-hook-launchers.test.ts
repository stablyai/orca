import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { writeEndpointFile } from '../../../../shared/agent-hook-listener/transport/endpoint-publication'
import { removeTree } from '../../../../shared/file-write/windows-transient-lock-removal'
import { buildCommandCodeManagedScript } from '../../../command-code/command-code-managed-script'
import { JcodeHookService } from '../../../jcode/hook-service'
import { getJcodeManagedScriptPath } from '../../../jcode/hook-settings'

describe.skipIf(process.platform !== 'win32')('Windows batch hook delivery', () => {
  const payload = '{"fixture":"exact ! metadata & payload"}'
  let root: string
  let server: Server
  let port: number
  let requests: URLSearchParams[]
  let tokens: (string | string[] | undefined)[]

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), 'orca-hook-batch-test-'))
    vi.stubEnv('USERPROFILE', root)
    vi.stubEnv('HOME', root)
    vi.stubEnv('CODEX_HOME', join(root, 'codex'))
    vi.stubEnv('CLAUDE_CONFIG_DIR', join(root, 'claude'))
    vi.stubEnv('JCODE_HOME', join(root, 'jcode'))
    requests = []
    tokens = []
    server = createServer((request, response) => {
      const chunks: Buffer[] = []
      request.on('data', (chunk: Buffer) => chunks.push(chunk))
      request.on('end', () => {
        requests.push(new URLSearchParams(Buffer.concat(chunks).toString()))
        tokens.push(request.headers['x-orca-agent-hook-token'])
        response.writeHead(204).end()
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('Expected a loopback server port')
    }
    port = address.port
  })

  afterEach(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    vi.unstubAllEnvs()
    await removeTree(root)
  })

  async function launch(scriptPath: string, overrides: NodeJS.ProcessEnv = {}): Promise<void> {
    const systemRoot = process.env.SystemRoot ?? 'C:\\Windows'
    const result = await runProcess({
      program: join(systemRoot, 'System32', 'cmd.exe'),
      args: ['/d', '/v:off', '/c', '@"%ORCA_TEST_HOOK%"'],
      windowsVerbatimArguments: true,
      cwd: root,
      env: {
        SystemRoot: systemRoot,
        USERPROFILE: root,
        HOME: root,
        CODEX_HOME: join(root, 'codex'),
        CLAUDE_CONFIG_DIR: join(root, 'claude'),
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

  it('recovers a scrubbed token from a literal percent path by port', async () => {
    const appData = join(root, 'AppData %ORCA_TEST_PATH%')
    const endpointDir = join(appData, 'orca-dev-wt', 'profile %ORCA_TEST_PATH%', 'agent-hooks')
    expect(
      writeEndpointFile(endpointDir, join(endpointDir, 'endpoint.cmd'), {
        port,
        token: 'fixture-token',
        env: 'fixture',
        version: '1'
      })
    ).toBe(true)
    const script = join(root, 'command-code.cmd')
    writeFileSync(script, buildCommandCodeManagedScript())

    await launch(script, {
      APPDATA: appData,
      ORCA_TEST_PATH: 'different folder',
      ORCA_AGENT_HOOK_TOKEN: ''
    })

    expect(requests).toHaveLength(1)
    expect(requests[0].get('payload')).toBe(payload)
  })

  it('silently skips a disappearing endpoint and delivers once with the later token', async () => {
    const appData = join(root, 'AppData')
    const staleDir = join(appData, 'orca-dev', 'agent-hooks')
    const stalePath = join(staleDir, 'endpoint.cmd')
    const liveDir = join(appData, 'orca', 'agent-hooks')
    const fields = { port, env: 'fixture', version: '1' }
    expect(writeEndpointFile(staleDir, stalePath, { ...fields, token: 'stale-token' })).toBe(true)
    expect(
      writeEndpointFile(liveDir, join(liveDir, 'endpoint.cmd'), { ...fields, token: 'later-token' })
    ).toBe(true)
    const script = join(root, 'command-code.cmd')
    const content = buildCommandCodeManagedScript()

    // Delete after the real scan selects a candidate, before its open, without a timing race.
    const selected = '  set "ORCA_COMMAND_CODE_ENDPOINT_FILE=%%~fF"'
    expect(content).toContain(selected)
    writeFileSync(
      script,
      content.replace(
        selected,
        [
          selected,
          '  if "%%~fF"=="%ORCA_TEST_STALE_ENDPOINT%" del "%%~fF"',
          '  if "%%~fF"=="%ORCA_TEST_STALE_ENDPOINT%" if exist "%%~fF" exit /b 42'
        ].join('\r\n')
      )
    )
    await launch(script, {
      APPDATA: appData,
      ORCA_AGENT_HOOK_TOKEN: '',
      ORCA_TEST_STALE_ENDPOINT: stalePath
    })

    expect(existsSync(stalePath)).toBe(false)
    expect(tokens).toEqual(['later-token'])
    expect(requests).toHaveLength(1)
    expect(requests[0].get('payload')).toBe(payload)
  })

  // Why (#62176): curl has no implicit loopback exemption, so HTTP_PROXY would send the post and the hook token to the proxy.
  it('posts straight to Orca when HTTP_PROXY is set', async () => {
    const proxied: string[] = []
    const proxy = createServer((request, response) => {
      proxied.push(`${request.method} ${request.url}`)
      response.writeHead(502).end()
    })
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve))
    const proxyAddress = proxy.address()
    if (!proxyAddress || typeof proxyAddress === 'string') {
      throw new Error('Expected a loopback proxy port')
    }
    try {
      const script = join(root, 'command-code.cmd')
      writeFileSync(script, buildCommandCodeManagedScript())

      await launch(script, { HTTP_PROXY: `http://127.0.0.1:${proxyAddress.port}` })
    } finally {
      await new Promise<void>((resolve) => proxy.close(() => resolve()))
    }

    expect(proxied).toEqual([])
    expect(tokens).toEqual(['fixture-token'])
    expect(requests).toHaveLength(1)
    expect(requests[0].get('payload')).toBe(payload)
  })

  it('forwards JCode metadata containing exclamation marks literally', async () => {
    expect(new JcodeHookService().install().managedHooksPresent).toBe(true)
    const worktreeId = 'C:\\folder! with !marks!'
    await launch(getJcodeManagedScriptPath(), {
      ORCA_WORKTREE_ID: worktreeId,
      ORCA_TAB_ID: 'fixture!tab',
      JCODE_HOOK_EVENT: 'post_tool',
      JCODE_HOOK_SESSION_ID: 'fixture-session',
      JCODE_HOOK_PAYLOAD: payload
    })

    expect(requests).toHaveLength(1)
    expect(requests[0].get('worktreeId')).toBe(worktreeId)
    expect(requests[0].get('tabId')).toBe('fixture!tab')
    expect(requests[0].get('payload')?.trim()).toBe(payload)
  })
})

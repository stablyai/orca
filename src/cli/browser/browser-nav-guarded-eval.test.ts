import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { describe, expect, it, vi } from 'vitest'
import { BROWSER_EXPECT_URL_RUNTIME_CAPABILITY } from '../../shared/browser/runtime/browser-runtime-capabilities'
import { getRuntimeMetadataPath } from '../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { reportCliError } from '../output/cli-error'
import { RuntimeClient } from '../runtime/client'
import { BROWSER_NAV_HANDLERS } from './browser-nav'

type Phase = 'preflight' | 'eval' | 'old-host' | 'server-outcome' | 'legacy' | 'input'

async function runEvaluation(phase: Phase) {
  await mkdir('.tmp', { recursive: true })
  const directory = await mkdtemp(join(process.cwd(), '.tmp', 'e'))
  const kind = process.platform === 'win32' ? 'named-pipe' : 'unix'
  const endpoint =
    kind === 'named-pipe' ? `\\\\.\\pipe\\orca-eval-test-${randomUUID()}` : join(directory, 's')
  const methods: string[] = []
  const runtimeId = 'synthetic-runtime'
  const server = createServer((socket) => {
    const lines = createInterface({ input: socket })
    lines.on('line', (line) => {
      const { id, method } = JSON.parse(line)
      methods.push(method)
      const reply = (response: object) =>
        socket.write(`${JSON.stringify({ id, _meta: { runtimeId }, ...response })}\n`)
      if (method === 'status.get' && phase !== 'preflight') {
        reply({ ok: true, result: { capabilities: [BROWSER_EXPECT_URL_RUNTIME_CAPABILITY] } })
      } else if (method === 'browser.evalGuarded' && phase === 'old-host') {
        reply({ ok: false, error: { code: 'method_not_found', message: 'Unknown method' } })
      } else if (method === 'browser.evalGuarded' && phase === 'server-outcome') {
        reply({
          ok: false,
          error: {
            code: 'browser_expected_profile_mismatch',
            message: 'Profile differs',
            data: { mayHaveStarted: false, browserPageId: 'page-1' }
          }
        })
      } else {
        socket.end()
      }
    })
  })
  server.listen(endpoint)
  try {
    await once(server, 'listening')
    await writeFile(
      getRuntimeMetadataPath(directory),
      JSON.stringify({
        runtimeId,
        pid: process.pid,
        authToken: randomUUID(),
        transports: [{ kind, endpoint }]
      })
    )
    const flags = new Map([
      ['expression', 'document.title'],
      ['page', 'page-1']
    ])
    if (phase !== 'legacy') {
      flags.set('expect-profile', 'profile-a')
      flags.set('expect-url', phase === 'input' ? 'relative' : 'https://example.test/form')
    }
    using output = vi.spyOn(console, 'log').mockImplementation(() => {})
    const client = new RuntimeClient(directory, 1_000, null, null)
    await BROWSER_NAV_HANDLERS.eval({ flags, client, cwd: directory, json: true }).catch(
      (error: unknown) => reportCliError(error, true)
    )
    return { response: JSON.parse(output.mock.calls[0][0]), methods }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rm(directory, { recursive: true, force: true })
  }
}

describe('guarded eval CLI outcome', () => {
  it('distinguishes a disconnect during status preflight from a disconnect after submission', async () => {
    const before = await runEvaluation('preflight')
    expect(before.methods).toEqual(['status.get'])
    expect(before.response).toMatchObject({
      ok: false,
      error: { code: 'runtime_unavailable', data: { mayHaveStarted: false } }
    })

    const after = await runEvaluation('eval')
    expect(after.methods).toEqual(['status.get', 'browser.evalGuarded'])
    expect(after.response).toMatchObject({
      ok: false,
      error: { code: 'runtime_unavailable', data: { mayHaveStarted: true } }
    })
  })

  it('preserves server proof and treats an older runtime’s refusal as pre-dispatch', async () => {
    const replied = await runEvaluation('server-outcome')
    expect(replied.response).toMatchObject({
      ok: false,
      error: {
        code: 'browser_expected_profile_mismatch',
        data: { browserPageId: 'page-1', mayHaveStarted: false }
      }
    })
    const unsupported = await runEvaluation('old-host')
    expect(unsupported.methods).toEqual(['status.get', 'browser.evalGuarded'])
    expect(unsupported.response).toMatchObject({
      ok: false,
      error: { code: 'method_not_found', data: { mayHaveStarted: false } }
    })
  })

  it('refuses malformed input before transport and leaves unguarded eval errors unchanged', async () => {
    const invalid = await runEvaluation('input')
    expect(invalid.methods).toEqual([])
    expect(invalid.response).toMatchObject({
      ok: false,
      error: { code: 'invalid_argument', data: { mayHaveStarted: false } }
    })
    const legacy = await runEvaluation('legacy')
    expect(legacy.methods).toEqual(['browser.eval'])
    expect(legacy.response.error).not.toHaveProperty('data.mayHaveStarted')
  })
})

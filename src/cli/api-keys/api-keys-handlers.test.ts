import { execFileSync } from 'node:child_process'
import { createWriteStream, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../dispatch/dispatch'
import { API_KEY_HANDLERS } from './api-keys-handlers'

const dirs: string[] = []
afterEach(() => {
  vi.unstubAllEnvs()
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function httpContext(dataFile: string, cwd: string, call = vi.fn()): HandlerContext {
  return {
    flags: new Map<string, string | boolean>([
      ['key', 'WEATHER_KEY'],
      ['url', 'https://api.weather.test/v1'],
      ['data-file', dataFile]
    ]),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only isRemote before the body.
    client: { isRemote: false, call } as unknown as HandlerContext['client'],
    cwd,
    json: true
  }
}

describe('orca http --data-file', () => {
  it('reports a file it cannot read as invalid_argument, and sends nothing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-keys-body-'))
    dirs.push(dir)
    const call = vi.fn()
    const missing = join(dir, 'missing.json')
    await expect(API_KEY_HANDLERS.http(httpContext(missing, dir, call))).rejects.toMatchObject({
      code: 'invalid_argument',
      message: `Could not read ${missing}: ENOENT`
    })
    expect(call).not.toHaveBeenCalled()
  })

  // Why a FIFO: it never ends, so a read that takes the whole file first would never get to the cap.
  it.skipIf(process.platform === 'win32')(
    'refuses a body over the cap once that much arrives, without reading the rest',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'orca-keys-body-'))
      dirs.push(dir)
      const fifo = join(dir, 'body')
      execFileSync('mkfifo', [fifo])
      const writer = createWriteStream(fifo)
      writer.on('error', () => {})
      writer.write(Buffer.alloc(600 * 1024, 'a'))
      const call = vi.fn()
      await expect(API_KEY_HANDLERS.http(httpContext(fifo, dir, call))).rejects.toMatchObject({
        code: 'invalid_argument',
        message: 'The request body is over 512 KiB.'
      })
      expect(call).not.toHaveBeenCalled()
      writer.destroy()
    },
    5_000
  )
})

describe('orca http --key', () => {
  it('refuses a valueless --output before the request is sent', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-keys-body-'))
    dirs.push(dir)
    const call = vi.fn()
    const context = httpContext(join(dir, 'missing.json'), dir, call)
    context.flags.delete('data-file')
    context.flags.set('output', true)
    await expect(API_KEY_HANDLERS.http(context)).rejects.toThrow('--output')
    expect(call).not.toHaveBeenCalled()
  })

  it('refuses a shell that forwards orca to the Orca host, and sends nothing', async () => {
    vi.stubEnv('ORCA_CLI_CWD', '/home/remote/project')
    const call = vi.fn()
    const context = httpContext('body.json', process.cwd(), call)
    context.flags.delete('data-file')
    for (const command of ['http', 'keys list', 'keys run'] as const) {
      await expect(API_KEY_HANDLERS[command](context)).rejects.toMatchObject({
        code: 'api_keys_unsupported'
      })
    }
    expect(call).not.toHaveBeenCalled()
  })
})

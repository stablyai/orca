import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../dispatch/dispatch'
import { ARTIFACT_HANDLERS } from './artifacts'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'orca-artifacts-'))
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(dir, { recursive: true, force: true })
})

it('shares an HTML file that Windows PowerShell saved as UTF-16', async () => {
  const path = join(dir, 'report.html')
  await writeFile(path, Buffer.from('\uFEFF<h1>Café</h1>\n', 'utf16le'))
  const call = vi.fn().mockImplementation(async (method: string) => ({
    result: method === 'settings.get' ? {} : { status: 'ok', value: {} }
  }))
  vi.spyOn(console, 'log').mockImplementation(() => {})

  await ARTIFACT_HANDLERS['artifacts share']({
    flags: new Map([['file', path]]),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only calls client.call.
    client: { call } as unknown as HandlerContext['client'],
    cwd: dir,
    json: true
  })

  expect(call).toHaveBeenCalledWith(
    'artifacts.share',
    expect.objectContaining({ content: '<h1>Café</h1>\n' })
  )
})

it('keeps the device wording on a desktop and names a headless server when publishing is off', async () => {
  const path = join(dir, 'report.md')
  await writeFile(path, '# Report\n')
  const refusal = async (authoritativeWindowId: number) => {
    const call = vi.fn().mockImplementation(async (method: string) => ({
      result:
        method === 'status.get'
          ? { authoritativeWindowId, machineName: 'build-box' }
          : { settings: { artifactSharingEnabled: false } }
    }))
    return ARTIFACT_HANDLERS['artifacts share']({
      flags: new Map([['file', path]]),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only calls client.call.
      client: { call } as unknown as HandlerContext['client'],
      cwd: dir,
      json: true
    }).catch((error: Error & { data?: unknown }) => ({ message: error.message, data: error.data }))
  }

  await expect(refusal(1)).resolves.toEqual({
    message:
      'Publishing artifacts is off for this device. Nothing running here — agents or the orca CLI — can mint public artifact links until you allow it.',
    data: {
      nextSteps: [
        'Open Settings → Artifacts in the Orca desktop app on this device.',
        'Turn on "Allow publishing public artifact links".',
        'Run the share command again.'
      ]
    }
  })
  await expect(refusal(0)).resolves.toEqual({
    message: 'Publishing is off for build-box.',
    data: {
      nextSteps: [
        'In Orca Settings > Artifacts, select build-box and turn on "Allow publishing public artifact links".',
        'Run the command again.'
      ]
    }
  })
})

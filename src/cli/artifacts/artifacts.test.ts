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
  const refusal = async (headlessServer?: true) => {
    const call = vi.fn().mockImplementation(async (method: string) => ({
      result:
        method === 'status.get'
          ? { headlessServer, machineName: 'build-box' }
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

  await expect(refusal()).resolves.toEqual({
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
  await expect(refusal(true)).resolves.toEqual({
    message: 'Publishing is off for build-box.',
    data: {
      nextSteps: [
        'In Orca Settings > Artifacts, select build-box and turn on "Allow publishing public artifact links".',
        'Run the command again.'
      ]
    }
  })
})

it('does not call an unreadable host a desktop when rejecting --environment', async () => {
  const call = vi.fn().mockRejectedValue(new Error('status unavailable'))
  await expect(
    ARTIFACT_HANDLERS['artifacts list']({
      flags: new Map([['environment', 'x']]),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only calls client.call.
      client: { call } as unknown as HandlerContext['client'],
      cwd: dir,
      json: true
    })
  ).rejects.toThrow(
    '`--environment` does not retarget artifact commands. Publishes as the Orca account signed in on this host.'
  )
})

it('keeps the next-page cursor on the --api-url cloud that issued it', async () => {
  const page = {
    artifacts: [
      {
        artifact: {
          version: 1 as const,
          slug: 'report',
          title: 'Report',
          originalFileName: null,
          sourceContentType: 'text/html',
          renderedContentType: 'text/html' as const,
          createdAt: '2026-12-14T00:00:00.000Z',
          updatedAt: '2026-12-14T00:00:00.000Z',
          expiresAt: '2027-01-14T00:00:00.000Z',
          byteSize: 10,
          deletedAt: null
        },
        shareUrl: 'https://artifacts.internal.example/a/report'
      }
    ],
    nextCursor: 'next-page'
  }
  const call = vi.fn().mockResolvedValue({ result: { status: 'ok', value: page } })
  const printed = vi.spyOn(console, 'log').mockImplementation(() => {})
  const list = (flags: [string, string][]) =>
    ARTIFACT_HANDLERS['artifacts list']({
      flags: new Map(flags),
      // SAFETY: the handler only calls client.call.
      client: { call } as unknown as HandlerContext['client'],
      cwd: dir,
      json: false
    })

  await list([['api-url', 'https://artifacts.internal.example']])
  expect(printed).toHaveBeenLastCalledWith(
    expect.stringContaining(
      'More artifacts: --cursor next-page --api-url https://artifacts.internal.example'
    )
  )

  await list([])
  const withoutCloud = String(printed.mock.calls.at(-1)?.[0])
  expect(withoutCloud).toContain('More artifacts: --cursor next-page')
  expect(withoutCloud).not.toContain('--api-url')
})

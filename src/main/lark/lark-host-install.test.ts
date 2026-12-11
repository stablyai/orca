import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installLarkHost } from './lark-host-install'

const requireFromHere = createRequire(import.meta.url)

describe('installLarkHost (switch OFF dark & free)', () => {
  const dirs: string[] = []

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('creates no SQLite file and loads neither LarkHostService nor @larksuiteoapi/node-sdk while switch is OFF', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'lark-switch-off-'))
    dirs.push(dir)

    const loadService = vi.fn(async () => import('./lark-host-service'))
    const instances: unknown[] = []

    const installed = installLarkHost({
      deps: {
        userDataPath: dir,
        getBots: () => [],
        seam: () => null,
        host: () => ({})
      },
      onInstance: (service) => instances.push(service),
      isEnabled: () => false,
      loadService
    })

    const ensured = await installed.ensureStarted()
    expect(ensured).toBeNull()
    expect(loadService).not.toHaveBeenCalled()
    expect(instances).toEqual([])
    expect(existsSync(join(dir, 'lark-state.json'))).toBe(false)
    expect(existsSync(join(dir, 'lark-state.sqlite'))).toBe(false)
    expect(
      Object.keys(requireFromHere.cache).some((id) => id.includes('@larksuiteoapi/node-sdk'))
    ).toBe(false)

    installed.stop()
  })

  it('unpublishes a host whose startup failed so a later call can retry', async () => {
    let starts = 0
    const stops: number[] = []
    const { LarkHostService } = await import('./lark-host-service')
    class StubService extends LarkHostService {
      override async start(): Promise<void> {
        starts += 1
        if (starts === 1) {
          throw new Error('credential store unavailable')
        }
      }
      override stop(): void {
        stops.push(starts)
      }
    }
    const published: unknown[] = []
    const installed = installLarkHost({
      deps: {
        userDataPath: '/unused',
        credentialStore: undefined,
        getBots: () => [],
        seam: () => null,
        host: () => ({})
      },
      onInstance: (service) => published.push(service),
      isEnabled: () => true,
      loadService: async () => ({ LarkHostService: StubService })
    })
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await installed.ensureStarted()).toBeNull()
    expect(stops).toEqual([1])
    expect(published.at(-1)).toBeNull()
    expect(await installed.ensureStarted()).toBeInstanceOf(StubService)
    installed.stop()
  })
})

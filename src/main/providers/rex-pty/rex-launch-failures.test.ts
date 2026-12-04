import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import type * as FsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as historyPaths from '../../pty/history/terminal-history-paths'
import * as launchGate from './rex-launch-gate'
import { RexControl } from './rex-control'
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
    const controller = new AbortController()
    const discard = vi.fn()
    const close = vi.fn()
    const call = vi.fn().mockResolvedValue({ host_id: 'fixture', instance_id: 'fixture' })
    vi.spyOn(launchGate, 'prepareRexLaunchGate').mockResolvedValue({
      directory: '/unused-fixture-gate',
      command: ['fixture'],
      release: vi.fn(async () => {}),
      discard
    })
    vi.spyOn(RexControl, 'connect').mockResolvedValue({ call, close } as unknown as RexControl)
    vi.mocked(rm).mockRejectedValueOnce(new Error('private filesystem error'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(
      prepareRexFreshSession(
        '/unused-fixture-socket',
        {
          cols: 80,
          rows: 24,
          cwd: tmpdir(),
          shellOverride: '/bin/bash',
          signal: controller.signal
        },
        async () => Buffer.from('fixture'),
        async () => {
          controller.abort()
        }
      )
    ).rejects.toBeInstanceOf(RexCreateNotSent)
    expect(call).toHaveBeenCalledOnce()
    expect(call.mock.calls[0]?.[0]).toBe('server.status')
    expect(discard).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
    expect(warn).toHaveBeenCalledExactlyOnceWith('[rex] Launch gate directory cleanup failed')
  })
})

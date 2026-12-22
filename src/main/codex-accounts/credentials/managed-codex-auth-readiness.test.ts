import { expect, it, vi } from 'vitest'
import * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createCodexAccountRecord,
  createCodexAuthJson,
  createManagedAuth
} from '../runtime-home/runtime-home-service-test-harness'
import { createCodexAccountSettings } from '../account-management/codex-account-settings-fixture'
import { waitForManagedCodexAuthReady } from './managed-codex-auth-readiness'

vi.mock('node:fs', async (original) => {
  const actual = await original<typeof fs>()
  return { ...actual, readFileSync: vi.fn(actual.readFileSync) }
})

it.each([false, true])(
  'reads a restored credential only for a live retry (live=%s)',
  async (live) => {
    const root = fs.mkdtempSync(join(tmpdir(), 'codex-ready-'))
    vi.useFakeTimers()
    try {
      const home = createManagedAuth(root, 'a', '{}')
      const row = createCodexAccountRecord('a', 'a@synthetic.test', 'a', home)
      let current = true
      const args = {
        codexHomePath: home,
        settings: createCodexAccountSettings(root, { codexManagedAccounts: [row] }),
        target: { runtime: 'host' as const },
        current: () => current
      }
      const reads = vi.mocked(fs.readFileSync)
      reads.mockClear()
      const waiting = waitForManagedCodexAuthReady(args)
      expect(reads.mock.calls).toHaveLength(1)
      current = live
      fs.writeFileSync(join(home, 'auth.json'), createCodexAuthJson('a@synthetic.test', 'a', 'new'))
      await vi.advanceTimersToNextTimerAsync()
      expect(reads.mock.calls).toHaveLength(live ? 2 : 1)
      expect(vi.getTimerCount()).toBe(0)
      expect(await waiting).toBe(live)
    } finally {
      vi.useRealTimers()
      fs.rmSync(root, { recursive: true, force: true })
    }
  }
)

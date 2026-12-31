import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import type { ClaudeAccountService } from '../claude-accounts/service'
import { createSignInTracker } from './account-sign-in-telemetry'
import { makeClaudeService, makeStore } from './account-sign-in-telemetry.test-fixture'

const makeRoot = () => {
  const dir = mkdtempSync(join(tmpdir(), 'sign-in-stop-'))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
const nextTurn = () => new Promise<string>((resolve) => setImmediate(resolve, 'pending'))

afterEach(() => {
  vi.useRealTimers()
})

it('gives up at quit after ten seconds on a cancelled login that cannot end', async () => {
  vi.useFakeTimers()
  const tracker = createSignInTracker('claude', () => [])
  tracker.begin().setCancel(() => true)
  const stopped = vi.fn()
  void tracker.stop().then(stopped)
  await vi.advanceTimersByTimeAsync(9_999)
  expect(stopped).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(stopped).toHaveBeenCalledOnce()
})

it('waits at quit until a cancelled login has ended, but not for setup', async () => {
  const gate = () => Promise.withResolvers<void>()
  const [setup, started, aborted, ended] = [gate(), gate(), gate(), gate()]
  const runLogin: ConstructorParameters<typeof ClaudeAccountService>[3] = async (...args) => {
    args[3]?.signal?.addEventListener('abort', () => aborted.resolve())
    started.resolve()
    await ended.promise
    throw new Error('Claude sign-in was cancelled.')
  }
  const claude = makeClaudeService(makeStore(true), makeRoot(), runLogin, () => setup.promise)
  const preparing = claude.addAccount()
  await claude.stopSignIn()
  setup.resolve()
  await expect(preparing).rejects.toThrow('cancelled')
  const running = claude.addAccount()
  await started.promise
  // The second call finds the cancel already accepted, as after a person's own Cancel.
  const stopping = Promise.race([claude.stopSignIn(), claude.stopSignIn()]).then(() => 'stopped')
  await aborted.promise
  expect(await Promise.race([stopping, nextTurn()])).toBe('pending')
  ended.resolve()
  expect(await stopping).toBe('stopped')
  await expect(running).rejects.toThrow('cancelled')
})

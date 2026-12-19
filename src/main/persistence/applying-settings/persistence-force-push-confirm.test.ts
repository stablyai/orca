import { closeTestStores, createStore, testState } from '../persistence-test-harness'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(plaintext, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8')
  }
}))

vi.mock('../../telemetry/client', () => ({ track: vi.fn() }))

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-force-push-confirm-'))
})

afterEach(async () => {
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
})

async function restartWith(skipForcePushConfirm: boolean): Promise<boolean> {
  const store = await createStore()
  store.updateSettings({ skipForcePushConfirm })
  await store.flushPendingOrThrowAsync()
  await closeTestStores()
  return (await createStore()).getSettings().skipForcePushConfirm
}

it('asks before Force Push by default, and keeps Don’t ask again and its reset across restarts', async () => {
  expect((await createStore()).getSettings().skipForcePushConfirm).toBe(false)
  await closeTestStores()
  expect(await restartWith(true)).toBe(true)
  await closeTestStores()
  expect(await restartWith(false)).toBe(false)
})

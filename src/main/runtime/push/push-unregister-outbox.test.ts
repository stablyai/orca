import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import type * as fs from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { PushUnregisterOutbox } from './push-unregister-outbox'

vi.mock('node:fs', async (importOriginal) => {
  const original = await importOriginal<typeof fs>()
  return { ...original, readFileSync: vi.fn(original.readFileSync) }
})

const OUTBOX_FILENAME = 'mobile-push-unregister-outbox.json'

function userDataDir(): string {
  return mkdtempSync(join(tmpdir(), 'orca-push-outbox-'))
}

describe('PushUnregisterOutbox', () => {
  it('survives a restart with the queued delete intact', () => {
    const dir = userDataDir()
    const first = new PushUnregisterOutbox(dir)
    const item = first.enqueue({ registrationId: 'reg-1', deviceId: 'device-1' })

    const reopened = new PushUnregisterOutbox(dir)
    expect(reopened.pending()).toEqual([item])
  })

  it('drops malformed rows instead of failing the whole load', () => {
    const dir = userDataDir()
    const valid = new PushUnregisterOutbox(dir).enqueue({
      registrationId: 'reg-1',
      deviceId: 'device-1'
    })
    const path = join(dir, OUTBOX_FILENAME)
    const stored: unknown[] = JSON.parse(readFileSync(path, 'utf-8'))
    writeFileSync(
      path,
      JSON.stringify([...stored, { reqId: 'broken' }, null, 'nope', { registrationId: '' }])
    )

    expect(new PushUnregisterOutbox(dir).pending()).toEqual([valid])
  })

  it('preserves unreadable pending deletes until the outbox can be reloaded', () => {
    const dir = userDataDir()
    const pending = new PushUnregisterOutbox(dir).enqueue({
      registrationId: 'reg-1',
      deviceId: 'device-1'
    })
    const path = join(dir, OUTBOX_FILENAME)
    const original = readFileSync(path, 'utf-8')
    vi.mocked(readFileSync).mockImplementationOnce(() => {
      throw Object.assign(new Error('temporarily unavailable'), { code: 'EIO' })
    })
    const unreadable = new PushUnregisterOutbox(dir)

    expect(() => unreadable.enqueue({ registrationId: 'reg-2', deviceId: 'device-2' })).toThrow(
      'Cannot overwrite unreadable push unregister outbox'
    )
    expect(readFileSync(path, 'utf-8')).toBe(original)
    const recovered = new PushUnregisterOutbox(dir)
    expect(recovered.pending()).toEqual([pending])
    recovered.enqueue({ registrationId: 'reg-2', deviceId: 'device-2' })
    expect(new PushUnregisterOutbox(dir).pending()).toHaveLength(2)
  })
})

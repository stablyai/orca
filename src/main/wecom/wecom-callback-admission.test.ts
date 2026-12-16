import { describe, expect, it } from 'vitest'
import { WeComCallbackAdmission } from './wecom-callback-admission'
import { WeComStateStore } from './wecom-state-store'

const BOT = 'wecom-bot-0001'
const FIXED_NOW = 1_000_000

/** The handling chain settles in microtasks only, so a few turns flush it without any timer. */
async function flushMicrotasks(turns = 8): Promise<void> {
  for (let turn = 0; turn < turns; turn += 1) {
    await Promise.resolve()
  }
}

function create() {
  const store = new WeComStateStore(':memory:')
  const admission = new WeComCallbackAdmission({ stateStore: store, now: () => FIXED_NOW })
  return { store, admission }
}

describe('WeComCallbackAdmission', () => {
  it('answers each callback once, so a platform re-push cannot wake a second turn', async () => {
    const { store, admission } = create()
    let handled = 0
    const handle = async (): Promise<void> => {
      handled += 1
    }

    expect(admission.accept({ wecomBotId: BOT, msgid: 'm1' }, handle)).toBe(true)
    expect(admission.accept({ wecomBotId: BOT, msgid: 'm1' }, handle)).toBe(false)
    await flushMicrotasks()
    expect(admission.accept({ wecomBotId: BOT, msgid: 'm1' }, handle)).toBe(false)

    expect(handled).toBe(1)
    expect(store.hasSeenMessage(BOT, 'm1', FIXED_NOW)).toBe(true)
    store.close()
  })

  it('leaves a callback unseen when it could not be answered, so a re-push retries it', async () => {
    const { store, admission } = create()
    let attempts = 0
    const failing = async (): Promise<void> => {
      attempts += 1
      throw new Error('conversations unavailable')
    }

    expect(admission.accept({ wecomBotId: BOT, msgid: 'm2' }, failing)).toBe(true)
    await flushMicrotasks()

    expect(store.hasSeenMessage(BOT, 'm2', FIXED_NOW)).toBe(false)
    expect(admission.accept({ wecomBotId: BOT, msgid: 'm2' }, failing)).toBe(true)
    expect(attempts).toBe(2)
    store.close()
  })

  it('drops a duplicate that arrives while the first is still being handled', async () => {
    const { store, admission } = create()
    const pending: (() => void)[] = []
    const waiting = (): Promise<void> =>
      new Promise((resolve) => {
        pending.push(resolve)
      })

    expect(admission.accept({ wecomBotId: BOT, msgid: 'm3' }, waiting)).toBe(true)
    expect(admission.accept({ wecomBotId: BOT, msgid: 'm3' }, waiting)).toBe(false)
    pending[0]!()
    await flushMicrotasks()
    expect(store.hasSeenMessage(BOT, 'm3', FIXED_NOW)).toBe(true)
    store.close()
  })
})

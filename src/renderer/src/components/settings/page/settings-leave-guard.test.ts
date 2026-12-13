import { describe, expect, it } from 'vitest'
import { leaveSettingsThen, registerSettingsLeaveGuard } from './settings-leave-guard'

/** A Settings visit whose discard question stays open until the test answers it. */
function openQuestion(): { answer: (approved: boolean) => void; unregister: () => void } {
  let answer: (approved: boolean) => void = () => {}
  const unregister = registerSettingsLeaveGuard(
    () =>
      new Promise<boolean>((resolve) => {
        answer = resolve
      })
  )
  return { answer: (approved) => answer(approved), unregister }
}

describe('leaveSettingsThen with a withdrawn request', () => {
  it('never leaves once the caller withdrew, even when the person approves afterwards', async () => {
    const question = openQuestion()
    const withdraw = new AbortController()
    let left = 0
    const request = leaveSettingsThen(
      () => true,
      () => {
        left += 1
      },
      withdraw.signal
    )

    withdraw.abort()
    question.answer(true)
    await request
    expect(left).toBe(0)

    // The withdrawn request does not block the next one on the same visit.
    const next = leaveSettingsThen(
      () => true,
      () => {
        left += 1
      }
    )
    question.answer(true)
    await next
    expect(left).toBe(1)
    question.unregister()
  })

  it('does not ask at all for a request that was withdrawn before it started', async () => {
    let asked = 0
    const unregister = registerSettingsLeaveGuard(async () => {
      asked += 1
      return true
    })
    const withdraw = new AbortController()
    withdraw.abort()
    let left = 0
    await leaveSettingsThen(
      () => true,
      () => {
        left += 1
      },
      withdraw.signal
    )
    expect(asked).toBe(0)
    expect(left).toBe(0)
    unregister()
  })
})

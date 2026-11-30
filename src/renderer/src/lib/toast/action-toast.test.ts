import { afterEach, describe, expect, it } from 'vitest'
import { toast } from 'sonner'
import { actionToast, actionToastDuration } from './action-toast'

const undo = { label: 'Undo', onClick: () => {} }

function lastToast(): unknown {
  return toast.getToasts().at(-1)
}

describe('actionToastDuration', () => {
  it('keeps an error with a button until dismissed', () => {
    expect(actionToastDuration('error', { action: { label: 'Retry', onClick: () => {} } })).toBe(
      Infinity
    )
  })

  it('closes a success with Undo after 6 s', () => {
    expect(actionToastDuration('success', { action: undo })).toBe(6000)
    expect(actionToastDuration('warning', { cancel: undo })).toBe(6000)
    expect(actionToastDuration('info', { interactiveBody: true })).toBe(6000)
  })

  it('keeps today timing for a toast without a button', () => {
    expect(actionToastDuration('error', {})).toBeUndefined()
    expect(actionToastDuration('success', { durationWithoutButton: 60_000 })).toBe(60_000)
    expect(actionToastDuration('message', { timing: 'recovers-user-data' })).toBeUndefined()
  })

  it("keeps an owner's own offer expiry", () => {
    expect(
      actionToastDuration('info', { action: undo, timing: { offerExpiresAfterMs: 5000 } })
    ).toBe(5000)
    // An error never expires, even when a caller bypasses the type.
    expect(
      actionToastDuration('error', { action: undo, timing: { offerExpiresAfterMs: 5000 } })
    ).toBe(Infinity)
  })

  it('keeps a data-recovery offer or an owner-held toast until dismissed', () => {
    expect(actionToastDuration('message', { action: undo, timing: 'recovers-user-data' })).toBe(
      Infinity
    )
    expect(actionToastDuration('warning', { action: undo, timing: 'stays' })).toBe(Infinity)
    expect(actionToastDuration('warning', { action: undo, timing: 'reads-as-error' })).toBe(
      Infinity
    )
    expect(actionToastDuration('warning', { timing: 'reads-as-error' })).toBeUndefined()
  })
})

describe('actionToast', () => {
  afterEach(() => {
    toast.dismiss()
  })

  it('rejects an offer expiry on an error at the type level', () => {
    // @ts-expect-error an error with a button always stays
    actionToast.error('Failed', { action: undo, timing: { offerExpiresAfterMs: 5000 } })
    expect(lastToast()).toMatchObject({ type: 'error', duration: Infinity })
  })

  it('hands Sonner the rule duration without its own fields', () => {
    actionToast.success('Hidden', { action: undo, interactiveBody: false })
    expect(lastToast()).toMatchObject({ type: 'success', duration: 6000 })
    expect(lastToast()).not.toHaveProperty('interactiveBody')

    actionToast.error('Failed', { action: undo })
    expect(lastToast()).toMatchObject({ type: 'error', duration: Infinity })
  })

  it('lets a buttonless reissue of a staying error close again', () => {
    actionToast.error('Failed', { id: 'reissue', action: undo })
    expect(lastToast()).toMatchObject({ id: 'reissue', duration: Infinity })
    actionToast.error('Failed again', { id: 'reissue', action: undefined })
    expect(toast.getToasts().filter((entry) => entry.id === 'reissue')).toHaveLength(1)
    expect(lastToast()).toMatchObject({ id: 'reissue', duration: undefined })
  })
})

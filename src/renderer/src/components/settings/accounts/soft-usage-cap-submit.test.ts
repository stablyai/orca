import { describe, expect, it, vi } from 'vitest'
import { submitSoftUsageCapChange } from './soft-usage-cap-submit'

describe('submitSoftUsageCapChange', () => {
  it('awaits async save completion before closing and blocks duplicate submissions while in flight', async () => {
    const saveGate = Promise.withResolvers<void>()
    let saving = false
    let saveError: string | null = 'stale error'
    const onSave = vi.fn(() => saveGate.promise)
    const onClose = vi.fn()

    const first = submitSoftUsageCapChange({
      cap: { sessionPercent: 30 },
      saveUnavailable: false,
      unavailableMessage: 'Turn on automatic switching.',
      fallbackErrorMessage: 'Save failed.',
      isSaving: () => saving,
      setSaving: (next) => {
        saving = next
      },
      setSaveError: (msg) => {
        saveError = msg
      },
      onSave,
      onClose
    })

    // While RPC is pending, dialog stays open, saving is true, stale error cleared, duplicate submit ignored.
    expect(saving).toBe(true)
    expect(saveError).toBeNull()
    expect(onClose).not.toHaveBeenCalled()

    await expect(
      submitSoftUsageCapChange({
        cap: { sessionPercent: 40 },
        saveUnavailable: false,
        unavailableMessage: 'Turn on automatic switching.',
        fallbackErrorMessage: 'Save failed.',
        isSaving: () => saving,
        setSaving: (next) => {
          saving = next
        },
        setSaveError: (msg) => {
          saveError = msg
        },
        onSave,
        onClose
      })
    ).resolves.toBe(false)
    expect(onSave).toHaveBeenCalledTimes(1)

    saveGate.resolve()
    await expect(first).resolves.toBe(true)
    expect(saving).toBe(false)
    expect(saveError).toBeNull()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('keeps dialog open with inline error on rejected save and closes cleanly once retry succeeds', async () => {
    let saving = false
    let saveError: string | null = null
    const onClose = vi.fn()

    await expect(
      submitSoftUsageCapChange({
        cap: { sessionPercent: 25, weeklyPercent: 50 },
        saveUnavailable: false,
        unavailableMessage: 'Turn on automatic switching.',
        fallbackErrorMessage: 'Save failed.',
        isSaving: () => saving,
        setSaving: (next) => {
          saving = next
        },
        setSaveError: (msg) => {
          saveError = msg
        },
        onSave: async () => {
          throw new Error('Host disconnected')
        },
        onClose
      })
    ).resolves.toBe(false)
    expect(saving).toBe(false)
    expect(saveError).toBe('Host disconnected')
    expect(onClose).not.toHaveBeenCalled()

    // Unavailable control refuses without closing or invoking save.
    const neverSave = vi.fn(async () => {})
    await expect(
      submitSoftUsageCapChange({
        cap: { sessionPercent: 25 },
        saveUnavailable: true,
        unavailableMessage: 'Turn on automatic switching.',
        fallbackErrorMessage: 'Save failed.',
        isSaving: () => saving,
        setSaving: (next) => {
          saving = next
        },
        setSaveError: (msg) => {
          saveError = msg
        },
        onSave: neverSave,
        onClose
      })
    ).resolves.toBe(false)
    expect(neverSave).not.toHaveBeenCalled()
    expect(saveError).toBe('Turn on automatic switching.')
    expect(onClose).not.toHaveBeenCalled()

    // Subsequent successful save clears error and closes.
    await expect(
      submitSoftUsageCapChange({
        cap: { sessionPercent: 25, weeklyPercent: 50 },
        saveUnavailable: false,
        unavailableMessage: 'Turn on automatic switching.',
        fallbackErrorMessage: 'Save failed.',
        isSaving: () => saving,
        setSaving: (next) => {
          saving = next
        },
        setSaveError: (msg) => {
          saveError = msg
        },
        onSave: async () => {},
        onClose
      })
    ).resolves.toBe(true)
    expect(saving).toBe(false)
    expect(saveError).toBeNull()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('ignores stale save completion or rejection after the originating dialog unmounts or is replaced', async () => {
    const saveA = Promise.withResolvers<void>()
    let activeTarget = 'account-a'
    const onClose = vi.fn()
    const setSaving = vi.fn()
    const setSaveError = vi.fn()

    const pendingA = submitSoftUsageCapChange({
      cap: { sessionPercent: 30 },
      saveUnavailable: false,
      unavailableMessage: 'Turn on automatic switching.',
      fallbackErrorMessage: 'Save failed.',
      isCurrent: () => activeTarget === 'account-a',
      isSaving: () => false,
      setSaving,
      setSaveError,
      onSave: () => saveA.promise,
      onClose
    })

    // User switches dialog to account B while A is still in flight.
    activeTarget = 'account-b'
    setSaving.mockClear()
    setSaveError.mockClear()

    saveA.resolve()
    await expect(pendingA).resolves.toBe(false)
    expect(onClose).not.toHaveBeenCalled()
    expect(setSaving).not.toHaveBeenCalled()
    expect(setSaveError).not.toHaveBeenCalled()

    // Rejection from an unmounted/replaced save also leaves B's error/saving state untouched.
    const saveB = Promise.withResolvers<void>()
    const pendingB = submitSoftUsageCapChange({
      cap: { sessionPercent: 40 },
      saveUnavailable: false,
      unavailableMessage: 'Turn on automatic switching.',
      fallbackErrorMessage: 'Save failed.',
      isCurrent: () => activeTarget === 'account-b',
      isSaving: () => false,
      setSaving,
      setSaveError,
      onSave: () => saveB.promise,
      onClose
    })
    activeTarget = 'account-c'
    setSaving.mockClear()
    setSaveError.mockClear()

    saveB.reject(new Error('late network error'))
    await expect(pendingB).resolves.toBe(false)
    expect(onClose).not.toHaveBeenCalled()
    expect(setSaving).not.toHaveBeenCalled()
    expect(setSaveError).not.toHaveBeenCalled()
  })
})

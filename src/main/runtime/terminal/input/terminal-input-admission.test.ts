import { describe, expect, it, vi } from 'vitest'
import { createMobileFocusGainBeforeWrite } from './terminal-input-admission'

describe('createMobileFocusGainBeforeWrite', () => {
  it('reports focus gained once, after the existing before-write, on the first mobile driving write', async () => {
    const order: string[] = []
    const beforeWrite = createMobileFocusGainBeforeWrite(
      async (ptyId) => {
        order.push(`gain:${ptyId}`)
      },
      {
        inputSource: 'mobile',
        inputKind: 'driving',
        beforeWrite: async () => {
          order.push('before')
        }
      }
    )
    await beforeWrite('pty-1', 'a')
    await beforeWrite('pty-1', 'b')
    expect(order).toEqual(['before', 'gain:pty-1', 'before'])
  })

  it('never reports focus gained for non-mobile or non-driving writes', async () => {
    const reportFocusGained = vi.fn(async () => {})
    for (const options of [
      { inputSource: 'desktop' as const, inputKind: 'driving' as const },
      { inputSource: 'mobile' as const, inputKind: 'query-reply' as const },
      { inputSource: undefined, inputKind: 'driving' as const }
    ]) {
      const beforeWrite = createMobileFocusGainBeforeWrite(reportFocusGained, options)
      await beforeWrite('pty-1', 'a')
    }
    expect(reportFocusGained).not.toHaveBeenCalled()
  })

  it('does not claim focus when the existing before-write refuses the write', async () => {
    const reportFocusGained = vi.fn(async () => {})
    const beforeWrite = createMobileFocusGainBeforeWrite(reportFocusGained, {
      inputSource: 'mobile',
      inputKind: 'driving',
      beforeWrite: async () => {
        throw new Error('terminal_guard_not_writable')
      }
    })
    await expect(beforeWrite('pty-1', 'a')).rejects.toThrow('terminal_guard_not_writable')
    expect(reportFocusGained).not.toHaveBeenCalled()
  })
})

// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { getAutomationRunStepKey } from './automation-run-identity-label'

const unmodified = {
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false
}

describe('getAutomationRunStepKey', () => {
  it('steps with the physical J/K key when the layout produces a non-Latin glyph', () => {
    expect(getAutomationRunStepKey({ ...unmodified, key: 'о', code: 'KeyJ' })).toBe('older')
    expect(getAutomationRunStepKey({ ...unmodified, key: 'л', code: 'KeyK' })).toBe('newer')
  })

  it('keeps Latin remaps such as Dvorak logical', () => {
    expect(getAutomationRunStepKey({ ...unmodified, key: 'x', code: 'KeyJ' })).toBeNull()
    expect(getAutomationRunStepKey({ ...unmodified, key: 'j', code: 'KeyD' })).toBe('older')
  })

  it('ignores dead keys and accented Latin letters on the J/K positions', () => {
    expect(getAutomationRunStepKey({ ...unmodified, key: 'Dead', code: 'KeyJ' })).toBeNull()
    expect(getAutomationRunStepKey({ ...unmodified, key: 'ü', code: 'KeyK' })).toBeNull()
  })

  it('ignores modified keys', () => {
    expect(
      getAutomationRunStepKey({ ...unmodified, key: 'j', code: 'KeyJ', ctrlKey: true })
    ).toBeNull()
    expect(
      getAutomationRunStepKey({ ...unmodified, key: 'о', code: 'KeyJ', altKey: true })
    ).toBeNull()
    expect(
      getAutomationRunStepKey({ ...unmodified, key: 'k', code: 'KeyK', metaKey: true })
    ).toBeNull()
    expect(
      getAutomationRunStepKey({ ...unmodified, key: 'л', code: 'KeyK', shiftKey: true })
    ).toBeNull()
  })
})

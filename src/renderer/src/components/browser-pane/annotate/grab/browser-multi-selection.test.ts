import { describe, expect, it } from 'vitest'
import type { BrowserGrabPayload } from '../../../../../../shared/browser/element-grab/browser-grab-types'
import { syntheticGrabPayload } from '../testing/synthetic-grab-payload.fixture'
import { selectedElementChipLabel } from './browser-multi-selection'

function payloadNamed(accessibleName: string): BrowserGrabPayload {
  const base = syntheticGrabPayload()
  return {
    ...base,
    target: { ...base.target, accessibility: { ...base.target.accessibility, accessibleName } }
  }
}

describe('selectedElementChipLabel', () => {
  it('backs off instead of splitting an emoji at the 29-unit cut', () => {
    expect(selectedElementChipLabel(payloadNamed(`${'a'.repeat(28)}😀 tail`))).toBe(
      `${'a'.repeat(28)}...`
    )
  })

  it('keeps an emoji that ends exactly at the 29-unit cut', () => {
    expect(selectedElementChipLabel(payloadNamed(`${'a'.repeat(27)}😀 tail`))).toBe(
      `${'a'.repeat(27)}😀...`
    )
  })
})

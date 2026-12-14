import { describe, expect, it } from 'vitest'
import { docPreviewZoomBadgePercent } from './use-doc-preview-zoom'

describe('docPreviewZoomBadgePercent', () => {
  it('displays exact app zoom percentage on reset instead of snapping to Chrome presets', () => {
    expect(docPreviewZoomBadgePercent(1, 'reset')).toBe(120)
    expect(docPreviewZoomBadgePercent(0, 'reset')).toBe(100)
  })

  it('uses Chrome page-zoom presets for step directions', () => {
    expect(docPreviewZoomBadgePercent(1, 'in')).toBe(125)
    expect(docPreviewZoomBadgePercent(1, 'out')).toBe(125)
  })
})

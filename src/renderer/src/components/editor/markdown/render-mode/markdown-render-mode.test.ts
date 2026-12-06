import { describe, expect, it } from 'vitest'
import { getMarkdownRenderMode } from './markdown-render-mode'

const base = { exceedsRichModeSizeLimit: false, hasRichModeUnsupportedContent: false }

describe('getMarkdownRenderMode', () => {
  it('renders split view mode as split', () => {
    expect(getMarkdownRenderMode({ ...base, viewMode: 'split' })).toBe('split')
  })

  it('keeps split for oversized files and unsupported syntax, since source stays the editor', () => {
    expect(
      getMarkdownRenderMode({
        exceedsRichModeSizeLimit: true,
        hasRichModeUnsupportedContent: true,
        viewMode: 'split'
      })
    ).toBe('split')
  })

  it('keeps existing behavior for the other modes', () => {
    expect(getMarkdownRenderMode({ ...base, viewMode: 'source' })).toBe('source')
    expect(getMarkdownRenderMode({ ...base, viewMode: 'preview' })).toBe('preview')
    expect(getMarkdownRenderMode({ ...base, viewMode: 'rich' })).toBe('rich-editor')
    expect(
      getMarkdownRenderMode({ ...base, hasRichModeUnsupportedContent: true, viewMode: 'rich' })
    ).toBe('preview')
  })
})

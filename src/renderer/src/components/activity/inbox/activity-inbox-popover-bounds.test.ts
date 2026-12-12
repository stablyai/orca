// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { readAppHeaderHeight } from './activity-inbox-popover-bounds'

describe('activity popover bounds', () => {
  it('reads the title bar height from the anchor', () => {
    const element = document.createElement('div')
    element.style.setProperty('--app-header-height', '30px')
    document.body.append(element)
    expect(readAppHeaderHeight(element)).toBe(30)
    element.remove()
  })

  it('treats a missing or bad title bar height as none', () => {
    const element = document.createElement('div')
    document.body.append(element)
    expect(readAppHeaderHeight(element)).toBe(0)
    element.style.setProperty('--app-header-height', 'auto')
    expect(readAppHeaderHeight(element)).toBe(0)
    element.remove()
  })
})

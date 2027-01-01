// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { sanitizePluginIconSvg } from './plugin-icon-svg'

// Shapes of real icon-pack files: gradients, clip paths, style attributes and editor metadata.
const GRADIENT_ICON = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"
     xmlns:inkscape="http://www.inkscape.org/namespaces/inkscape" viewBox="0 0 32 32"
     inkscape:version="1.3">
  <defs>
    <linearGradient id="a" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#3178c6"/>
      <stop offset="1" style="stop-color:#235a97"/>
    </linearGradient>
    <clipPath id="clip"><rect width="32" height="32" rx="4"/></clipPath>
  </defs>
  <g clip-path="url(#clip)">
    <rect width="32" height="32" fill="url(#a)"/>
    <path d="M10 16h12" stroke="#fff" stroke-width="2"/>
  </g>
  <inkscape:grid id="g1"/>
</svg>`

describe('sanitizePluginIconSvg', () => {
  it('keeps multi-color icons with gradients and internal references, and drops editor metadata', () => {
    const icon = sanitizePluginIconSvg(GRADIENT_ICON)
    expect(icon?.monochrome).toBe(false)
    expect(icon?.svg).toContain('url(#a)')
    expect(icon?.svg).toContain('clip-path="url(#clip)"')
    expect(icon?.svg).toContain('stop-color:#235a97')
    expect(icon?.svg).not.toContain('inkscape')
  })

  it.each([
    ['script', '<script>alert(1)</script>', 'script'],
    ['foreign content', '<foreignObject><div/></foreignObject>', 'foreignObject'],
    ['a style element', '<style>*{fill:red}</style>', 'style>'],
    ['use', '<use href="#a"/>', 'use'],
    ['an event handler', '<rect onclick="x()"/>', 'onclick'],
    [
      'any-prefix href',
      '<rect xmlns:x="http://www.w3.org/1999/xlink" x:href="https://evil"/>',
      'evil'
    ],
    ['an external url()', '<rect fill="url(https://evil/x.svg#a)"/>', 'evil'],
    ['a style url()', '<rect style="fill:url(https://evil)"/>', 'evil']
  ])('removes %s', (_label, body, forbidden) => {
    const icon = sanitizePluginIconSvg(
      `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">${body}<rect width="1" height="1"/></svg>`
    )
    expect(icon?.svg).toBeDefined()
    expect(icon?.svg).not.toContain(forbidden)
  })

  it('keeps static text and tspan icons with typography attributes', () => {
    const jsonIcon = sanitizePluginIconSvg(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16" fill="none"><text x="8" y="11.5" font-size="9" font-family="monospace" font-weight="700" letter-spacing="0.02em" fill="#A3823E" text-anchor="middle">{ }</text></svg>`
    )
    expect(jsonIcon?.monochrome).toBe(false)
    expect(jsonIcon?.svg).toContain('<text ')
    expect(jsonIcon?.svg).toContain('font-family="monospace"')
    expect(jsonIcon?.svg).toContain('font-size="9"')
    expect(jsonIcon?.svg).toContain('font-weight="700"')
    expect(jsonIcon?.svg).toContain('letter-spacing="0.02em"')
    expect(jsonIcon?.svg).toContain('text-anchor="middle"')
    expect(jsonIcon?.svg).toContain('{ }</text>')

    const monochromeTspan = sanitizePluginIconSvg(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><text x="8" y="11.5" text-anchor="middle"><tspan fill="currentColor" dy="0">{ }</tspan></text></svg>`
    )
    expect(monochromeTspan?.monochrome).toBe(true)
    expect(monochromeTspan?.svg).toContain('<tspan ')
    expect(monochromeTspan?.svg).toContain('{ }</tspan>')

    const decoratedParent = sanitizePluginIconSvg(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><text y="12" text-decoration="underline"><tspan fill="currentColor">A</tspan></text></svg>`
    )
    expect(decoratedParent?.monochrome).toBe(false)

    const emptyDecoratedSibling = sanitizePluginIconSvg(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><text y="12"><tspan fill="currentColor">A</tspan><tspan text-decoration="underline"/></text></svg>`
    )
    expect(emptyDecoratedSibling?.monochrome).toBe(true)
  })

  it('strips unsafe elements and attributes inside text', () => {
    const icon = sanitizePluginIconSvg(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><text x="8" y="11" onclick="x()" font-family="url(https://evil/f.woff)"><script>alert(1)</script><a href="javascript:alert(1)">bad</a><textPath href="#p">bad</textPath>{ }</text></svg>`
    )
    expect(icon?.svg).toContain('{ }')
    expect(icon?.svg).not.toContain('onclick')
    expect(icon?.svg).not.toContain('evil')
    expect(icon?.svg).not.toContain('script')
    expect(icon?.svg).not.toContain('<a')
    expect(icon?.svg).not.toContain('textPath')
  })

  it('rejects SVGs with no remaining drawable content', () => {
    expect(sanitizePluginIconSvg('<svg xmlns="http://www.w3.org/2000/svg"/>')).toBeNull()
    expect(
      sanitizePluginIconSvg('<svg xmlns="http://www.w3.org/2000/svg"><use href="#a"/></svg>')
    ).toBeNull()
    expect(
      sanitizePluginIconSvg(
        '<svg xmlns="http://www.w3.org/2000/svg"><defs><rect width="1" height="1"/></defs></svg>'
      )
    ).toBeNull()
    expect(
      sanitizePluginIconSvg(
        '<svg xmlns="http://www.w3.org/2000/svg"><text><title>only metadata</title></text></svg>'
      )
    ).toBeNull()
    expect(
      sanitizePluginIconSvg(
        '<svg xmlns="http://www.w3.org/2000/svg"><title><text y="12">A</text></title></svg>'
      )
    ).toBeNull()
    expect(
      sanitizePluginIconSvg(
        '<svg xmlns="http://www.w3.org/2000/svg"><desc><rect width="1" height="1"/></desc></svg>'
      )
    ).toBeNull()
  })

  it('rejects documents that are not one SVG', () => {
    expect(sanitizePluginIconSvg('<html/>')).toBeNull()
    expect(sanitizePluginIconSvg('<svg xmlns="urn:other"><path/></svg>')).toBeNull()
    expect(sanitizePluginIconSvg('<svg xmlns="http://www.w3.org/2000/svg"><g></svg>')).toBeNull()
  })
})

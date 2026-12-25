import { describe, expect, it } from 'vitest'
import { unwrapSupportedCssFallbacks } from '../../../build-plugins/renderer-css-supported-fallbacks'

const COLOR_MIX = '@supports (color: color-mix(in lab, red, red))'

describe('unwrapSupportedCssFallbacks', () => {
  it('unwraps always-true probes and drops only fully overridden same-selector fallbacks', () => {
    const css = `
      .a { background-color: #71717b0a }
      ${COLOR_MIX} { .a { background-color: color-mix(in oklab, var(--z) 4%, transparent) } }
      .b { color: red; outline-color: var(--ring) }
      ${COLOR_MIX} { .b { outline-color: color-mix(in oklab, var(--ring) 50%, transparent) } }
      .c { color: blue }
      ${COLOR_MIX} { .d { color: color-mix(in oklab, var(--d) 5%, transparent) } }
      .e { color: red !important }
      ${COLOR_MIX} { .e { color: color-mix(in oklab, var(--e) 5%, transparent) } }
      :root, :host { --x: #fff }
      @supports (color: lab(0% 0 0)) { :root, :host { --x: lab(100% 0 0) } }
      .g { --tw-gradient-position: to top }
      @supports (background-image: linear-gradient(in lab, red, red)) { .g { --tw-gradient-position: to top in oklab } }
      @layer utilities {
        @media (min-width: 10px) {
          .f { border-color: #000 }
          ${COLOR_MIX} { .f { border-color: color-mix(in oklab, var(--f) 5%, transparent) } }
        }
      }
      @supports (display: grid) { .h { display: grid } }
      @supports not (color: color-mix(in lab, red, red)) { .i { color: red } }
    `
    expect(unwrapSupportedCssFallbacks(css)).toBe(
      [
        '.a{background-color:color-mix(in oklab, var(--z) 4%, transparent)}',
        '.b{color:red;outline-color:var(--ring)}',
        '.b{outline-color:color-mix(in oklab, var(--ring) 50%, transparent)}',
        '.c{color:#00f}',
        '.d{color:color-mix(in oklab, var(--d) 5%, transparent)}',
        '.e{color:red!important}',
        '.e{color:color-mix(in oklab, var(--e) 5%, transparent)}',
        ':root,:host{--x:lab(100% 0 0)}',
        '.g{--tw-gradient-position:to top in oklab}',
        '@layer utilities{@media (min-width:10px){.f{border-color:color-mix(in oklab, var(--f) 5%, transparent)}}}',
        '@supports (display:grid){.h{display:grid}}',
        '@supports not (color:color-mix(in lab, red, red)){.i{color:red}}'
      ].join('')
    )
  })

  it('leaves css without probes untouched', () => {
    const css = '.a { color: red }\n'
    expect(unwrapSupportedCssFallbacks(css)).toBe(css)
  })
})

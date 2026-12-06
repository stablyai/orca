import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const projectDir = fileURLToPath(new URL('../../../..', import.meta.url))
const mobileDir = join(projectDir, 'mobile')
const mobileRequire = createRequire(join(mobileDir, 'package.json'))

// The page's Tailwind stylesheet for the design system's className styles (NativeWind on native).
// Utilities stay unlayered and load after RN-Web's sheet, which RN-Web puts first in <head>, so they
// beat RN-Web's View/Text defaults. No preflight: RN-Web resets the page itself.
export async function buildMobileWebAppUiStyle() {
  const postcss = mobileRequire('postcss')
  const tailwind = mobileRequire('@tailwindcss/postcss')
  const { buildUiThemeCss } = await import(
    pathToFileURL(join(mobileDir, 'scripts', 'ui-theme-css.mjs')).href
  )
  const input = [
    "@import 'tailwindcss/theme.css' layer(theme) source(none);",
    "@import 'tailwindcss/utilities.css' source(none);",
    "@import 'nativewind/theme';",
    buildUiThemeCss('web'),
    `@source '${join(mobileDir, 'app')}';`,
    `@source '${join(mobileDir, 'src')}';`,
    "@source not '**/*.test.ts';",
    "@source not '**/*.test.tsx';"
  ].join('\n')
  const result = await postcss([tailwind({ base: mobileDir, optimize: { minify: true } })]).process(
    input,
    { from: join(mobileDir, 'web-ui.css') }
  )
  return result.css
}

// The page's inline <style> tags after the resets: desktop's sleek scrollbars, then the design system.
export async function readMobileWebAppStyleTags() {
  const [scrollbarStyle, uiStyle] = await Promise.all([
    readFile(join(projectDir, 'src/shared/styles/scrollbar-sleek.css'), 'utf8').then((style) =>
      // The shared desktop stylesheet can be checked out as CRLF on Windows.
      style.replace(/\r\n/g, '\n')
    ),
    buildMobileWebAppUiStyle()
  ])
  return `<style id="orca-scrollbars">${scrollbarStyle}</style>\n<style id="orca-ui">${uiStyle}</style>`
}

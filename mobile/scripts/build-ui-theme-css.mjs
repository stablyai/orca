import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { buildUiThemeCss } from './ui-theme-css.mjs'

const outputPath = path.resolve(
  import.meta.dirname,
  '..',
  'src',
  'ui',
  'theme',
  'ui-theme.native.generated.css'
)

// Metro's NativeWind transform reads this file through global.css; rewrite only on change so
// Metro's cache and watchers stay quiet.
export function ensureUiThemeCss() {
  const css = buildUiThemeCss('native')
  let current = null
  try {
    current = readFileSync(outputPath, 'utf8')
  } catch {}
  if (current !== css) {
    mkdirSync(path.dirname(outputPath), { recursive: true })
    writeFileSync(outputPath, css)
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  ensureUiThemeCss()
}

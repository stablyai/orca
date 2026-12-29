import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { brotliDecompressSync } from 'node:zlib'
import { buildSync, transformSync } from 'esbuild'

const [bundle, output] = process.argv.slice(2)
if (!bundle || !output) {
  throw new Error(
    'Expected a trusted desktop mobile-web directory and a new Android assets directory'
  )
}

const manifest = JSON.parse(readFileSync(path.join(bundle, 'manifest.json'), 'utf8'))
if (manifest.schemaVersion !== 1 || !/^[a-f0-9]{64}$/.test(manifest.buildId)) {
  throw new Error('Invalid mobile-web manifest')
}

// A failed build never publishes an index or reuses an earlier build's replacements.
mkdirSync(output)
const directory = path.join(output, 'orca-huawei-92')
mkdirSync(directory)
const write = (file, bytes) => writeFileSync(path.join(directory, file), bytes)
const scripts = {}
let replacements = 0
for (const asset of manifest.assets.filter((item) => item.path.endsWith('.js'))) {
  if (!/^assets\/[a-f0-9]{16}\.js$/.test(asset.path) || Object.hasOwn(scripts, asset.path)) {
    throw new Error('Unexpected script path')
  }
  const file = path.join(bundle, asset.path)
  const data = existsSync(file)
    ? readFileSync(file)
    : brotliDecompressSync(readFileSync(file + '.br'))
  const digest = createHash('sha256').update(data).digest('hex')
  if (digest !== asset.sha256) {
    throw new Error('Desktop script does not match the manifest')
  }
  const compile = (target) =>
    transformSync(data, {
      target,
      format: 'esm',
      minifyWhitespace: true,
      legalComments: 'inline',
      charset: 'utf8'
    }).code
  const legacy = compile('chrome92')
  const replace = legacy !== compile('esnext')
  scripts[asset.path] = { digest, replace }
  if (replace) {
    write(digest + '.js', legacy)
    replacements++
  }
}

if (Object.keys(scripts).length === 0) {
  throw new Error('No desktop scripts found')
}
const { outputFiles } = buildSync({
  entryPoints: [path.join(import.meta.dirname, 'huawei-webview-92-polyfills.mjs')],
  bundle: true,
  write: false,
  format: 'iife',
  minify: true,
  target: 'chrome92',
  legalComments: 'inline',
  platform: 'browser'
})
write('compat.js', outputFiles[0].contents)
write('core-js-license.txt', readFileSync(new URL(import.meta.resolve('core-js/LICENSE'))))
write('index.json', JSON.stringify({ buildId: manifest.buildId, scripts }))
console.log('Verified', Object.keys(scripts).length, 'scripts and converted', replacements)

// Compares the seed `pnpm -C mobile install` generated with the fonts and images a fresh page build emits.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { MOBILE_WEB_SEED_DIRS } from '../../../../mobile/scripts/build-mobile-web-seed.mjs'
import { bundleMobileWebApp } from './build-mobile-web-app-bundle.mjs'
import { sha256Hex } from './mobile-web-bundle-manifest.mjs'

const { images } = await bundleMobileWebApp()
const emitted = new Map(images.map(({ name, bytes }) => [sha256Hex(bytes), { name, bytes }]))
const problems = []
for (const directory of MOBILE_WEB_SEED_DIRS) {
  const { assets } = JSON.parse(await readFile(join(directory, 'seed.json'), 'utf8'))
  const seeded = new Set(assets.map((asset) => asset.sha256))
  for (const { sha256, byteLength } of assets) {
    const bytes = await readFile(join(directory, sha256))
    if (sha256Hex(bytes) !== sha256 || bytes.byteLength !== byteLength) {
      problems.push(`${directory}/${sha256} does not match its seed.json entry`)
    }
  }
  for (const [sha256, { name, bytes }] of emitted) {
    if (!seeded.has(sha256)) {
      problems.push(`${directory} lacks ${name} (${String(bytes.byteLength)} bytes)`)
    }
  }
  const unused = assets.filter((asset) => !emitted.has(asset.sha256))
  if (unused.length > 0) {
    const bytes = unused.reduce((total, asset) => total + asset.byteLength, 0)
    console.warn(
      `::warning title=Mobile web seed::${String(unused.length)} file(s), ${String(bytes)} bytes, ` +
        `are in ${directory} but not in the page: ${unused.map((asset) => asset.sha256).join(', ')}`
    )
  }
}
if (problems.length > 0) {
  console.error(
    `[check-mobile-web-seed] phones would download these from the computer:\n  ${problems.join('\n  ')}\n` +
      'Run `pnpm -C mobile install`, or add the new source folder to SEED_SOURCES in mobile/scripts/build-mobile-web-seed.mjs.'
  )
  process.exit(1)
}
const total = images.reduce((sum, { bytes }) => sum + bytes.byteLength, 0)
console.log(
  `[check-mobile-web-seed] OK: ${String(images.length)} fonts and images, ${String(total)} bytes`
)

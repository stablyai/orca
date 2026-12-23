import { createHash } from 'node:crypto'
import { globSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const mobileRoot = path.resolve(import.meta.dirname, '..')
const shellModule = path.join(mobileRoot, 'modules', 'orca-mobile-web-shell')

// The iOS podspec and Android's default assets folder package these; generation-seed-location.ts reads them.
export const MOBILE_WEB_SEED_DIRS = [
  path.join(shellModule, 'ios', 'mobile-web-seed'),
  path.join(shellModule, 'android', 'src', 'main', 'assets', 'mobile-web-seed')
]

// Every font and image the web bundle emits; check-mobile-web-seed.mjs fails when one is missing here.
const SEED_SOURCES = [
  'assets/bot-mascots/*.webp',
  'assets/fonts/*-{Latin,LatinExt,Regular}.woff2',
  'node_modules/expo-router/assets/{error,unmatched}.png',
  'node_modules/katex/dist/fonts/*.woff2',
  '../src/shared/agent-icons/*.png',
  '../src/shared/bot-mascots/*-rim.webp',
  '../src/shared/bot-mascots/outfits/*.webp'
]

// One file per content hash, listed in hash order, so the same sources always give the same seed.
async function collectSeed() {
  const files = new Map()
  for (const pattern of SEED_SOURCES) {
    const matches = globSync(pattern, { cwd: mobileRoot })
    if (matches.length === 0) {
      throw new Error(`[build-mobile-web-seed] no file matches ${pattern}`)
    }
    for (const match of matches) {
      const bytes = await readFile(path.join(mobileRoot, match))
      files.set(createHash('sha256').update(bytes).digest('hex'), bytes)
    }
  }
  return [...files].sort(([left], [right]) => (left < right ? -1 : 1))
}

async function main() {
  const files = await collectSeed()
  const assets = files.map(([sha256, bytes]) => ({ sha256, byteLength: bytes.byteLength }))
  for (const directory of MOBILE_WEB_SEED_DIRS) {
    await rm(directory, { recursive: true, force: true })
    await mkdir(directory, { recursive: true })
    for (const [sha256, bytes] of files) {
      await writeFile(path.join(directory, sha256), bytes)
    }
    await writeFile(path.join(directory, 'seed.json'), `${JSON.stringify({ assets })}\n`)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main()
}

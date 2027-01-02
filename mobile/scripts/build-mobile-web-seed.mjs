import { createHash } from 'node:crypto'
import { globSync } from 'node:fs'
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { GENERATION_SEED_PLATFORMS } from '../src/mobile-web-shell/generations/generation-seed-platforms.mjs'
import { isDirectInvocation } from '../../config/scripts/tool-invocation/script-entry-detection.mjs'

const mobileRoot = path.resolve(import.meta.dirname, '..')
const shellModule = path.join(mobileRoot, 'modules', 'orca-mobile-web-shell')

// The iOS podspec and Android's default assets folder package these; generation-seed-location.ts reads them.
const SEED_DIR_BY_PLATFORM = {
  ios: path.join(shellModule, 'ios', 'mobile-web-seed'),
  android: path.join(shellModule, 'android', 'src', 'main', 'assets', 'mobile-web-seed')
}
export const MOBILE_WEB_SEED_DIRS = GENERATION_SEED_PLATFORMS.map(
  (platform) => SEED_DIR_BY_PLATFORM[platform]
)

// Every font and image the web bundle emits; check-mobile-web-seed.mjs fails when one is missing here.
const SEED_SOURCES = [
  'assets/bot-mascots/*.webp',
  'assets/fonts/*-{Latin,LatinExt,Regular}.woff2',
  'assets/whats-new/*.webp',
  'node_modules/expo-router/assets/{error,unmatched}.png',
  'node_modules/katex/dist/fonts/*.woff2',
  '../src/shared/agent-icons/*.png',
  '../src/shared/bot-mascots/*-rim.webp',
  '../src/shared/bot-mascots/outfits/*.webp'
]

// Shipped beside the fonts they cover, outside seed.json, so the app never offers them as page files.
const FONT_LICENSES = 'assets/fonts/*-OFL.txt'

// One file per content hash, listed in hash order, so the same sources always give the same seed.
async function collectSeed() {
  const files = new Map()
  for (const pattern of SEED_SOURCES) {
    const matches = globSync(pattern, { cwd: mobileRoot })
    if (matches.length === 0) {
      // Never fail an install or release over this: phones fetch what the seed lacks, and Mobile Checks reports it.
      console.warn(`[build-mobile-web-seed] no file matches ${pattern}`)
    }
    for (const match of matches) {
      const bytes = await readFile(path.join(mobileRoot, match))
      files.set(createHash('sha256').update(bytes).digest('hex'), bytes)
    }
  }
  return [...files].sort(([left], [right]) => (left < right ? -1 : 1))
}

// What a release app should carry: the seed, its index and the licences, or nothing on a platform turned off.
export async function packagedSeedFileCount(platform) {
  if (!GENERATION_SEED_PLATFORMS.includes(platform)) {
    return 0
  }
  const files = await collectSeed()
  return files.length + 1 + globSync(FONT_LICENSES, { cwd: mobileRoot }).length
}

async function main() {
  const files = await collectSeed()
  const licenses = globSync(FONT_LICENSES, { cwd: mobileRoot })
  if (licenses.length === 0) {
    throw new Error(`[build-mobile-web-seed] no file matches ${FONT_LICENSES}`)
  }
  const assets = files.map(([sha256, bytes]) => ({ sha256, byteLength: bytes.byteLength }))
  // A platform turned off must not package what an earlier install left.
  for (const directory of Object.values(SEED_DIR_BY_PLATFORM)) {
    await rm(directory, { recursive: true, force: true })
  }
  for (const directory of MOBILE_WEB_SEED_DIRS) {
    await mkdir(directory, { recursive: true })
    for (const [sha256, bytes] of files) {
      await writeFile(path.join(directory, sha256), bytes)
    }
    for (const license of licenses) {
      await copyFile(path.join(mobileRoot, license), path.join(directory, path.basename(license)))
    }
    await writeFile(path.join(directory, 'seed.json'), `${JSON.stringify({ assets })}\n`)
  }
}

if (isDirectInvocation(import.meta.url, process.argv[1])) {
  await main()
}

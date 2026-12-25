const { createHash } = require('node:crypto')
const { createReadStream, createWriteStream, existsSync } = require('node:fs')
const { mkdir, rename, rm } = require('node:fs/promises')
const { join } = require('node:path')
const { Readable } = require('node:stream')
const { pipeline } = require('node:stream/promises')
const { setTimeout } = require('node:timers/promises')
const release = require('./stably-electron-release.json')
const { devDependencies } = require('../package.json')

// Packaged apps use Stably's Electron: upstream plus the Chromium patches behind low-power animations.
// https://github.com/stablyai/electron. Development and tests keep the npm package's stock binary.

const RETRY_DELAYS_MS = [5_000, 30_000]

/** @returns {{ fileName: string, sha256: string } | null} null to package stock Electron */
function findStablyElectron(platform, arch, electronVersion = devDependencies.electron) {
  // Never hold back an Electron update for the patch; the setting hides itself on stock Electron.
  if (release.electronVersion !== electronVersion) {
    return null
  }
  const fileName = `electron-v${electronVersion}-${platform}-${arch}.zip`
  const sha256 = release.sha256[fileName]
  if (!sha256) {
    throw new Error(`stably-electron-release.json has no checksum for ${fileName}`)
  }
  return { fileName, sha256 }
}

async function sha256Of(file) {
  const hash = createHash('sha256')
  await pipeline(createReadStream(file), hash)
  return hash.digest('hex')
}

/** @type {Map<string, string>} */
const zipByTarget = new Map()

/** Call before packing: a failure in electron-builder's own `electronDist` hook would silently package stock Electron. */
async function prepareStablyElectron(
  platform,
  arch,
  { electronVersion, retryDelaysMs = RETRY_DELAYS_MS } = {}
) {
  const artifact = findStablyElectron(platform, arch, electronVersion)
  if (!artifact) {
    console.warn(`Packaging stock Electron, as ${release.tag} is another version.`)
    return
  }
  const { defaultElectronCacheDir } =
    await import('./scripts/electron-installation/prune-electron-download-cache.mjs')
  const directory = join(defaultElectronCacheDir(), `stably-${release.tag}`)
  const zip = join(directory, artifact.fileName)
  if (!existsSync(zip) || (await sha256Of(zip)) !== artifact.sha256) {
    await mkdir(directory, { recursive: true })
    await downloadVerified(artifact, zip, retryDelaysMs)
  }
  zipByTarget.set(`${platform}-${arch}`, zip)
}

async function downloadVerified({ fileName, sha256 }, destination, retryDelaysMs) {
  const url = `https://github.com/stablyai/electron/releases/download/${release.tag}/${fileName}`
  const partial = `${destination}.${process.pid}.partial`
  for (let attempt = 0; ; attempt += 1) {
    try {
      const response = await fetch(url)
      if (!response.ok || !response.body) {
        throw new Error(`HTTP ${response.status}`)
      }
      await pipeline(Readable.fromWeb(response.body), createWriteStream(partial))
      const actual = await sha256Of(partial)
      if (actual !== sha256) {
        throw new Error(`its SHA-256 is ${actual} instead of ${sha256}`)
      }
      await rename(partial, destination)
      return
    } catch (error) {
      await rm(partial, { force: true })
      if (attempt === retryDelaysMs.length) {
        throw new Error(`Cannot use ${url}: ${error.message}`, { cause: error })
      }
      await setTimeout(retryDelaysMs[attempt])
    }
  }
}

/** electron-builder's `electronDist` hook. */
function stablyElectronDist({ platformName, arch }) {
  return zipByTarget.get(`${platformName}-${arch}`) ?? null
}

/** electron-builder leaves these in place for a custom `electronDist`. */
async function removeUnusedElectronFiles(appOutDir, resourcesDir) {
  await rm(join(resourcesDir, 'default_app.asar'), { force: true })
  await rm(join(appOutDir, 'version'), { force: true })
}

module.exports = {
  findStablyElectron,
  prepareStablyElectron,
  removeUnusedElectronFiles,
  stablyElectronDist
}

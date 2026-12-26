import { globSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

function manifests(packageDir) {
  return globSync(['package.json', 'headless/package.json', 'addons/*/package.json'], {
    cwd: packageDir
  }).map((file) => {
    const path = join(packageDir, file)
    return { path, manifest: JSON.parse(readFileSync(path, 'utf8')) }
  })
}

/** Upstream stamps every npm release with the commit it was built from. */
async function fetchReleases(name) {
  const url = `https://registry.npmjs.org/${name.replace('/', '%2f')}`
  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(`${url}: ${response.status}`)
  }
  const { versions, time } = await response.json()
  return Object.values(versions)
    .filter(({ commit }) => commit)
    .map(({ version, commit }) => ({ version, commit, published: time[version] }))
    .sort((a, b) => a.published.localeCompare(b.published))
}

export async function newestRelease() {
  const release = (await fetchReleases('@xterm/xterm')).at(-1)
  if (!release) {
    throw new Error('No npm release of @xterm/xterm names its commit')
  }
  return release
}

/** Looks up each package's npm release built from `commit`, before the merge changes any file. */
export async function findReleases(packageDir, commit) {
  return Promise.all(
    manifests(packageDir).map(async ({ path, manifest }) => {
      const releases = await fetchReleases(manifest.name)
      const release = releases.findLast((candidate) => candidate.commit === commit)
      return { path, name: manifest.name, version: release?.version }
    })
  )
}

/** Sets each package's version to its release; returns the packages without one. */
export function updateVersions(releases) {
  for (const { path, version } of releases) {
    if (version) {
      const manifest = JSON.parse(readFileSync(path, 'utf8'))
      writeFileSync(path, `${JSON.stringify({ ...manifest, version }, null, 2)}\n`)
    }
  }
  return releases.filter(({ version }) => !version).map(({ name }) => name)
}

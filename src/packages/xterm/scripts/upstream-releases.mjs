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

/** Sets each package's version to the npm release built from `commit`; returns those without one. */
export async function updateVersions(packageDir, commit) {
  const entries = await Promise.all(
    manifests(packageDir).map(async (entry) => {
      const releases = await fetchReleases(entry.manifest.name)
      return { ...entry, release: releases.findLast((release) => release.commit === commit) }
    })
  )
  for (const { path, manifest, release } of entries) {
    if (release) {
      const updated = { ...manifest, version: release.version }
      writeFileSync(path, `${JSON.stringify(updated, null, 2)}\n`)
    }
  }
  return entries.filter(({ release }) => !release).map(({ manifest }) => manifest.name)
}

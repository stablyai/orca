import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { parseAllDocuments } from 'yaml'

export function parseLockedNpmPackages(contents) {
  const packages = {}
  for (const document of parseAllDocuments(contents)) {
    if (document.errors.length) {
      throw document.errors[0]
    }
    Object.assign(packages, document.toJS()?.packages)
  }
  return packages
}

export function lockedNpmArchiveIdentity(packages, name, version) {
  const integrity = packages[`${name}@${version}`]?.resolution?.integrity
  if (typeof integrity !== 'string' || !/^sha512-[A-Za-z0-9+/]+=*$/.test(integrity)) {
    throw new Error(`The lockfile does not pin ${name}@${version}`)
  }
  return {
    integrity,
    url: `https://registry.npmjs.org/${name}/-/${name.split('/').at(-1)}-${version}.tgz`
  }
}

export function verifyLockedNpmArchive(bytes, integrity, sizeLimit) {
  if (bytes.length > sizeLimit) {
    throw new Error('npm archive exceeds the size limit')
  }
  if (`sha512-${createHash('sha512').update(bytes).digest('base64')}` !== integrity) {
    throw new Error('npm archive does not match the lockfile integrity')
  }
}

export async function materializeLockedNpmArchive({ archivePath, integrity, url, sizeLimit }) {
  try {
    verifyLockedNpmArchive(await readFile(archivePath), integrity, sizeLimit)
    return
  } catch {
    // Re-fetch a missing or incomplete cache entry.
  }
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) })
  if (!response.ok || !response.body) {
    await response.body?.cancel()
    throw new Error(`npm download failed for ${url}: ${response.status} ${response.statusText}`)
  }
  const chunks = []
  let length = 0
  for await (const chunk of response.body) {
    length += chunk.length
    if (length > sizeLimit) {
      throw new Error('npm archive exceeds the size limit')
    }
    chunks.push(chunk)
  }
  const bytes = Buffer.concat(chunks)
  verifyLockedNpmArchive(bytes, integrity, sizeLimit)
  await mkdir(dirname(archivePath), { recursive: true })
  const partialPath = `${archivePath}.partial-${randomUUID()}`
  try {
    await writeFile(partialPath, bytes, { flag: 'wx' })
    await rename(partialPath, archivePath)
  } finally {
    await rm(partialPath, { force: true })
  }
}

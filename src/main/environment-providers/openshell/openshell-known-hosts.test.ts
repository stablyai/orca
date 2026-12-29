import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { forgetKnownHost, recordKnownHostEntries } from './openshell-known-hosts'

const ALIAS = 'openshell-orca-0123456789ab.default'
const USER_ENTRIES = [
  '# keep me',
  'github.com ssh-ed25519 AAAAgithub',
  '|1|hashedsalt=|hashedhost= ssh-ed25519 AAAAhashed',
  `${ALIAS}.example.com ssh-ed25519 AAAAlookalike`,
  '@cert-authority *.corp ssh-ed25519 AAAAca'
].join('\n')

describe('OpenShell known_hosts entries', () => {
  let dir: string | null = null
  afterEach(async () => {
    if (dir) {
      await rm(dir, { recursive: true, force: true })
    }
  })

  // The file belongs to the user: only the sandbox's own lines may ever change.
  it('adds, replaces and removes only the sandbox alias', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'openshell-known-hosts-'))
    const file = path.join(dir, 'known_hosts')
    await writeFile(file, USER_ENTRIES)

    await recordKnownHostEntries(ALIAS, [`${ALIAS} ssh-ed25519 AAAAold`], file)
    await recordKnownHostEntries(ALIAS, [`${ALIAS} ssh-ed25519 AAAAnew`], file)
    expect(await readFile(file, 'utf8')).toBe(`${USER_ENTRIES}\n${ALIAS} ssh-ed25519 AAAAnew\n`)

    await forgetKnownHost(ALIAS, file)
    expect(await readFile(file, 'utf8')).toBe(`${USER_ENTRIES}\n`)

    // A line can name several hosts; the others keep their key and marker.
    await writeFile(
      file,
      `lab,${ALIAS},10.0.0.5 ssh-rsa AAAAshared me\n@revoked ${ALIAS},old k K\n`
    )
    await forgetKnownHost(ALIAS, file)
    expect(await readFile(file, 'utf8')).toBe(
      'lab,10.0.0.5 ssh-rsa AAAAshared me\n@revoked old k K\n'
    )
  })

  // Two workspaces starting and one being deleted at once must not drop each other's keys.
  it('keeps every key when records and removals run concurrently', async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'openshell-known-hosts-'))
    const file = path.join(dir, 'known_hosts')
    const alias = (kind: string, index: number): string => `openshell-orca-${kind}${index}.default`
    const indexes = Array.from({ length: 10 }, (_, index) => index)
    await writeFile(file, indexes.map((i) => `${alias('old', i)} ssh-ed25519 AAAAold\n`).join(''))

    await Promise.all(
      indexes.flatMap((i) => [
        forgetKnownHost(alias('old', i), file),
        recordKnownHostEntries(alias('new', i), [`${alias('new', i)} ssh-ed25519 AAAAnew`], file)
      ])
    )

    const lines = (await readFile(file, 'utf8')).trim().split('\n').sort()
    expect(lines).toEqual(indexes.map((i) => `${alias('new', i)} ssh-ed25519 AAAAnew`).sort())
  })
})

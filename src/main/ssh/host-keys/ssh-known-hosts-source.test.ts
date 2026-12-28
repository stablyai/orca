import { afterEach, describe, expect, it } from 'vitest'
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import '../config/ssh-g-config-resolution'
import { matchKnownHosts, readHostKeyType, type KnownHostsEntry } from './ssh-known-hosts'
import { loadKnownHostsEvidence, resolveKnownHostsFileList } from './ssh-known-hosts-source'

const ED_A = 'AAAAC3NzaC1lZDI1NTE5AAAAIKqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq'
const ED_B = 'AAAAC3NzaC1lZDI1NTE5AAAAILu7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7u7'
const ED_C = 'AAAAC3NzaC1lZDI1NTE5AAAAIMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzMzM'

const blob = (base64: string): Buffer => Buffer.from(base64, 'base64')
const hostLine = (hosts: string, key: string): string => `${hosts} ssh-ed25519 ${key}\n`

function verdict(entries: KnownHostsEntry[], host: string, key: string): string {
  return matchKnownHosts(entries, {
    host,
    port: 22,
    keyType: readHostKeyType(blob(key)) ?? '',
    key: blob(key)
  })
}

const roots: string[] = []
const savedHome = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }

async function createRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'orca-known-hosts-'))
  roots.push(root)
  return root
}

afterEach(async () => {
  for (const key of ['HOME', 'USERPROFILE'] as const) {
    const value = savedHome[key]
    if (value === undefined) {
      delete process.env[key]
    } else {
      process.env[key] = value
    }
  }
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

// The caller runs `matchKnownHosts` once over the union, so a hit in any file wins.
const loadKnownHostsEntries = async (files: readonly string[]): Promise<KnownHostsEntry[]> =>
  (await loadKnownHostsEvidence(files)).entries

it.skipIf(process.platform === 'win32')(
  'keeps a valid trust file when joining the following token would exceed the filename limit',
  async () => {
    const first = join(await createRoot(), 'a'.repeat(235))
    const second = 'b'.repeat(35)
    await writeFile(first, hostLine('shared.example', ED_A))
    const files = await resolveKnownHostsFileList([first, second], {})
    expect(verdict(await loadKnownHostsEntries(files), 'shared.example', ED_A)).toBe('match')
  }
)

describe('the union of known_hosts entries', () => {
  it('lets a hit in either file win over a disagreeing entry in the other', async () => {
    const root = await createRoot()
    const first = join(root, 'first')
    const second = join(root, 'second')
    await writeFile(first, hostLine('shared.example', ED_A))
    await writeFile(second, hostLine('shared.example', ED_B))

    const entries = await loadKnownHostsEntries([first, second])

    expect(verdict(entries, 'shared.example', ED_A)).toBe('match')
    expect(verdict(entries, 'shared.example', ED_B)).toBe('match')
    expect(verdict(entries, 'shared.example', ED_C)).toBe('mismatch')
  })
})

// Distinguish normal absence from withheld evidence in an existing unreadable source.
describe('loadKnownHostsEvidence', () => {
  // A new profile has no known_hosts yet; absence is not unreadable evidence.
  it('does not count an absent file as unreadable', async () => {
    const root = await createRoot()

    const evidence = await loadKnownHostsEvidence([
      join(root, 'known_hosts'),
      join(root, 'known_hosts2')
    ])

    expect(evidence.unreadableFileCount).toBe(0)
    expect(evidence.entries).toEqual([])
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'counts a file that exists but will not open',
    async () => {
      const root = await createRoot()
      const unreadable = join(root, 'known_hosts')
      await writeFile(unreadable, hostLine('secret.example', ED_B))
      await chmod(unreadable, 0o000)

      const evidence = await loadKnownHostsEvidence([unreadable])

      expect(evidence.unreadableFileCount).toBe(1)
    }
  )
})

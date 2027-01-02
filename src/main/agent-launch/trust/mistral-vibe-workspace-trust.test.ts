import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse } from 'smol-toml'
import { afterEach, describe, expect, it } from 'vitest'
import { markMistralVibeWorkspaceTrusted } from './mistral-vibe-workspace-trust'

const tempDirs: string[] = []

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function setup(trustFile: string | null): { home: string; root: string; trustPath: string } {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'orca-vibe-trust-')))
  tempDirs.push(root)
  const home = join(root, 'home')
  const trustPath = join(home, '.vibe', 'trusted_folders.toml')
  mkdirSync(join(home, '.vibe'), { recursive: true })
  if (trustFile !== null) {
    writeFileSync(trustPath, trustFile)
  }
  return { home, root, trustPath }
}

function workspace(root: string, name: string): string {
  const path = join(root, name)
  mkdirSync(path, { recursive: true })
  return path
}

const readLists = (path: string) => parse(readFileSync(path, 'utf8'))

describe('markMistralVibeWorkspaceTrusted', () => {
  it('keeps every decision when workers launch at once, and never overrides a decline', async () => {
    const { home, root, trustPath } = setup('trusted = [ "/repo" ]\nuntrusted = [ "/declined" ]\n')
    const a = workspace(root, 'a')
    const b = workspace(root, 'b')
    const c = workspace(root, 'c')
    // Three distinct paths: two can survive an unqueued race through the retry.
    await Promise.all([a, b, c, a].map((path) => markMistralVibeWorkspaceTrusted(path, home)))
    // Launch order is not write order: realpath resolves before the queue.
    const lists = readLists(trustPath)
    expect(lists).toEqual({
      trusted: expect.arrayContaining(['/repo', a, b, c]),
      untrusted: ['/declined']
    })
    expect(lists.trusted).toHaveLength(4)

    const declinedParent = workspace(root, 'declined/sub')
    const declinedText = `trusted = []\nuntrusted = [ ${JSON.stringify(join(root, 'declined'))} ]\n`
    writeFileSync(trustPath, declinedText)
    await markMistralVibeWorkspaceTrusted(declinedParent, home)
    expect(readFileSync(trustPath, 'utf8')).toBe(declinedText)

    for (const unreadable of [
      Buffer.from('trusted = [ "/repo"\n'),
      Buffer.from('trusted = "/repo"\n'),
      Buffer.concat([Buffer.from('trusted = [ "/bad'), Buffer.from([0xff]), Buffer.from('" ]\n')]),
      Buffer.from('\uFEFFtrusted = []\n')
    ]) {
      writeFileSync(trustPath, unreadable)
      await markMistralVibeWorkspaceTrusted(a, home)
      expect(readFileSync(trustPath).toString('hex')).toBe(unreadable.toString('hex'))
    }
  })

  it('creates the store when Vibe has none yet', async () => {
    const { home, root, trustPath } = setup(null)
    const a = workspace(root, 'a')
    await markMistralVibeWorkspaceTrusted(a, home)
    expect(readLists(trustPath)).toEqual({ trusted: [a], untrusted: [] })
  })
})

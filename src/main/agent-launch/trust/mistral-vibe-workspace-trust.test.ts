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

const readLists = (path: string): unknown => parse(readFileSync(path, 'utf8'))

describe('markMistralVibeWorkspaceTrusted', () => {
  it('keeps every decision when workers launch at once, and never overrides a decline', async () => {
    const { home, root, trustPath } = setup('trusted = [ "/repo" ]\nuntrusted = [ "/declined" ]\n')
    const a = workspace(root, 'a')
    const b = workspace(root, 'b')
    await Promise.all([
      markMistralVibeWorkspaceTrusted(a, home),
      markMistralVibeWorkspaceTrusted(b, home),
      markMistralVibeWorkspaceTrusted(a, home)
    ])
    expect(readLists(trustPath)).toEqual({ trusted: ['/repo', a, b], untrusted: ['/declined'] })

    const declinedParent = workspace(root, 'declined/sub')
    const declinedText = `trusted = []\nuntrusted = [ ${JSON.stringify(join(root, 'declined'))} ]\n`
    writeFileSync(trustPath, declinedText)
    await markMistralVibeWorkspaceTrusted(declinedParent, home)
    expect(readFileSync(trustPath, 'utf8')).toBe(declinedText)

    for (const unreadable of ['trusted = [ "/repo"\n', 'trusted = "/repo"\n']) {
      writeFileSync(trustPath, unreadable)
      await markMistralVibeWorkspaceTrusted(a, home)
      expect(readFileSync(trustPath, 'utf8')).toBe(unreadable)
    }
  })

  it('creates the store when Vibe has none yet', async () => {
    const { home, root, trustPath } = setup(null)
    const a = workspace(root, 'a')
    await markMistralVibeWorkspaceTrusted(a, home)
    expect(readLists(trustPath)).toEqual({ trusted: [a], untrusted: [] })
  })
})

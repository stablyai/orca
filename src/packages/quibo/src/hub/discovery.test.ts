import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { findHubRoot } from './discovery'

const sandbox = mkdtempSync(join(tmpdir(), 'quibo-discovery-'))
const home = join(sandbox, 'home')
const outside = join(sandbox, 'outside')

function hub(name: string): string {
  const root = join(sandbox, name)
  mkdirSync(join(root, 'deep', 'er'), { recursive: true })
  writeFileSync(join(root, 'workspace.json'), '{}')
  return root
}

const walked = hub('walked')
const pointed = hub('pointed')
const forced = hub('forced')
mkdirSync(outside)
mkdirSync(join(home, '.config', 'factory'), { recursive: true })
writeFileSync(join(home, '.config', 'factory', 'hub'), `${pointed}\n`)

afterAll(() => rmSync(sandbox, { recursive: true, force: true }))

describe('hub discovery', () => {
  it('prefers FACTORY_HUB, then the upward walk, then the pointer file', () => {
    const cwd = join(walked, 'deep', 'er')
    expect(findHubRoot({ env: { FACTORY_HUB: forced }, cwd, home })).toBe(forced)
    expect(findHubRoot({ env: {}, cwd, home })).toBe(walked)
    expect(findHubRoot({ env: {}, cwd: outside, home })).toBe(pointed)
  })

  it('refuses a FACTORY_HUB without a hub file instead of picking another project', () => {
    expect(() => findHubRoot({ env: { FACTORY_HUB: outside }, cwd: walked, home })).toThrow(
      'has no workspace.json'
    )
  })
})

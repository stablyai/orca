import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  describeDshProfilesMissingHookPackages,
  isDshVersionCompatibleWithRange
} from './dsh-hook-packages'

const tempDirs: string[] = []
async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-dsh-hooks-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function writePkg(dir: string, content: Record<string, unknown>): Promise<void> {
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'package.json'), JSON.stringify(content))
}

describe('describeDshProfilesMissingHookPackages', () => {
  it('flags missing packages and incompatible 0.0.1-rc.5 bridge manifests against a 0.2.2-rc.5 profile', async () => {
    const dshHome = await makeTempDir()
    const profileDir = join(dshHome, 'profiles', 'dsh-tui')
    await writePkg(profileDir, { name: 'dsh-tui-profile' })
    await writePkg(join(profileDir, 'node_modules', '@deepseek-ai', 'dsh-agent'), {
      name: '@deepseek-ai/dsh-agent',
      version: '0.2.2-rc.5'
    })

    // Missing both hook packages.
    const missing = await describeDshProfilesMissingHookPackages(dshHome)
    expect(missing).toContain('missing @deepseek-ai/dsh-hooks-claude-code')
    expect(missing).toContain('@deepseek-ai/dsh-hooks-claude-code@0.2.2-rc.5')

    // Stale npm latest (0.0.1-rc.5) is incompatible with 0.2.2-rc.5 engine peers.
    await writePkg(join(profileDir, 'node_modules', '@deepseek-ai', 'dsh-hooks-claude-code'), {
      name: '@deepseek-ai/dsh-hooks-claude-code',
      version: '0.0.1-rc.5',
      peerDependencies: { '@deepseek-ai/dsh-agent': '^0.0.1-rc.5' }
    })
    await writePkg(join(profileDir, 'node_modules', '@deepseek-ai', 'dsh-hook-protocol'), {
      name: '@deepseek-ai/dsh-hook-protocol',
      version: '0.0.1-rc.5'
    })
    const incompatible = await describeDshProfilesMissingHookPackages(dshHome)
    expect(incompatible).toContain('incompatible @deepseek-ai/dsh-hooks-claude-code@0.0.1-rc.5')
    expect(incompatible).toContain('profile runs 0.2.2-rc.5')

    // Matching runtime line passes cleanly.
    await writePkg(join(profileDir, 'node_modules', '@deepseek-ai', 'dsh-hooks-claude-code'), {
      name: '@deepseek-ai/dsh-hooks-claude-code',
      version: '0.2.2-rc.5',
      peerDependencies: { '@deepseek-ai/dsh-agent': '^0.2.2-rc.5' }
    })
    await writePkg(join(profileDir, 'node_modules', '@deepseek-ai', 'dsh-hook-protocol'), {
      name: '@deepseek-ai/dsh-hook-protocol',
      version: '0.2.2-rc.5'
    })
    expect(await describeDshProfilesMissingHookPackages(dshHome)).toBeNull()
    expect(isDshVersionCompatibleWithRange('0.2.2-rc.5', '^0.2.2-rc.6')).toBe(false)
    expect(isDshVersionCompatibleWithRange('0.2.2-rc.5', '>=0.3.0')).toBe(false)
  })

  it('skips oversized manifests and reports when profile enumeration is capped', async () => {
    const dshHome = await makeTempDir()
    const oversizedDir = join(dshHome, 'profiles', 'oversized-manifest')
    await mkdir(oversizedDir, { recursive: true })
    await writeFile(
      join(oversizedDir, 'package.json'),
      JSON.stringify({ name: 'oversized', pad: 'x'.repeat(300 * 1024) })
    )
    expect(await describeDshProfilesMissingHookPackages(dshHome)).toBeNull()

    const cappedHome = await makeTempDir()
    await Promise.all(
      Array.from({ length: 80 }, async (_, index) => {
        const profileDir = join(cappedHome, 'profiles', `prof-${String(index).padStart(3, '0')}`)
        await writePkg(profileDir, { name: `prof-${index}` })
        await writePkg(join(profileDir, 'node_modules', '@deepseek-ai', 'dsh-hooks-claude-code'), {
          name: '@deepseek-ai/dsh-hooks-claude-code',
          version: '0.2.2-rc.5'
        })
        await writePkg(join(profileDir, 'node_modules', '@deepseek-ai', 'dsh-hook-protocol'), {
          name: '@deepseek-ai/dsh-hook-protocol',
          version: '0.2.2-rc.5'
        })
      })
    )
    const detail = await describeDshProfilesMissingHookPackages(cappedHome)
    expect(detail).toContain('additional entries were not verified')
  })
})

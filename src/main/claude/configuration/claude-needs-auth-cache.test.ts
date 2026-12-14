import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { forgetClaudeNeedsAuth } from './claude-needs-auth-cache'

const dirs: string[] = []
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'claude-needs-auth-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('forgetClaudeNeedsAuth', () => {
  it('drops only requested names, handles BOM, and skips writing when unchanged', async () => {
    const dir = tempDir()
    const file = join(dir, 'mcp-needs-auth-cache.json')
    writeFileSync(
      file,
      `\uFEFF${JSON.stringify({ cloudflare: { timestamp: 1 }, linear: { timestamp: 2 } })}`
    )

    await forgetClaudeNeedsAuth(dir, ['cloudflare'])
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ linear: { timestamp: 2 } })

    const oldTime = new Date(1_700_000_000_000)
    utimesSync(file, oldTime, oldTime)
    await forgetClaudeNeedsAuth(dir, ['cloudflare'])
    expect(statSync(file).mtimeMs).toBe(oldTime.getTime())

    // Cached clean snapshot must still prune a key that is present in the cache.
    await forgetClaudeNeedsAuth(dir, ['linear'])
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({})
  })

  it.skipIf(process.platform === 'win32')(
    'writes through a symlink without replacing the link and keeps POSIX mode',
    async () => {
      const dir = tempDir()
      const target = join(dir, 'real-cache.json')
      const link = join(dir, 'mcp-needs-auth-cache.json')
      writeFileSync(
        target,
        JSON.stringify({ cloudflare: { timestamp: 1 }, keep: { timestamp: 2 } }),
        { mode: 0o600 }
      )
      symlinkSync(target, link)

      await forgetClaudeNeedsAuth(dir, ['cloudflare'])

      expect(lstatSync(link).isSymbolicLink()).toBe(true)
      expect(JSON.parse(readFileSync(target, 'utf8'))).toEqual({ keep: { timestamp: 2 } })
      expect(statSync(target).mode & 0o777).toBe(0o600)
    }
  )

  it('leaves missing, directory, malformed, and non-object caches untouched without throwing', async () => {
    const missingDir = tempDir()
    await expect(forgetClaudeNeedsAuth(missingDir, ['cloudflare'])).resolves.toBeUndefined()

    const folderDir = tempDir()
    mkdirSync(join(folderDir, 'mcp-needs-auth-cache.json'))
    await expect(forgetClaudeNeedsAuth(folderDir, ['cloudflare'])).resolves.toBeUndefined()

    const corruptDir = tempDir()
    const corruptFile = join(corruptDir, 'mcp-needs-auth-cache.json')
    writeFileSync(corruptFile, '{not-json')
    await expect(forgetClaudeNeedsAuth(corruptDir, ['cloudflare'])).resolves.toBeUndefined()
    expect(readFileSync(corruptFile, 'utf8')).toBe('{not-json')

    const arrayDir = tempDir()
    const arrayFile = join(arrayDir, 'mcp-needs-auth-cache.json')
    writeFileSync(arrayFile, '["cloudflare"]')
    await expect(forgetClaudeNeedsAuth(arrayDir, ['cloudflare'])).resolves.toBeUndefined()
    expect(readFileSync(arrayFile, 'utf8')).toBe('["cloudflare"]')
  })

  it('serializes concurrent prunes so disjoint removals and unrelated entries are preserved', async () => {
    const dir = tempDir()
    const file = join(dir, 'mcp-needs-auth-cache.json')
    writeFileSync(
      file,
      JSON.stringify({
        a: { timestamp: 1 },
        b: { timestamp: 2 },
        c: { timestamp: 3 },
        keep: { timestamp: 4 }
      })
    )

    await Promise.all([
      forgetClaudeNeedsAuth(dir, ['a']),
      forgetClaudeNeedsAuth(dir, ['b']),
      forgetClaudeNeedsAuth(dir, ['c'])
    ])

    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ keep: { timestamp: 4 } })
  })

  it.skipIf(process.platform === 'win32')(
    'serializes concurrent prunes across a directory symlink alias and its real directory',
    async () => {
      const realDir = tempDir()
      const aliasParent = tempDir()
      const aliasDir = join(aliasParent, 'claude-alias')
      symlinkSync(realDir, aliasDir)
      const file = join(realDir, 'mcp-needs-auth-cache.json')
      writeFileSync(
        file,
        JSON.stringify({ a: { timestamp: 1 }, b: { timestamp: 2 }, keep: { timestamp: 3 } })
      )

      await Promise.all([
        forgetClaudeNeedsAuth(aliasDir, ['a']),
        forgetClaudeNeedsAuth(realDir, ['b'])
      ])

      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ keep: { timestamp: 3 } })
    }
  )
})

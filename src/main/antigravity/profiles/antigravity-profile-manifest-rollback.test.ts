import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as bridge from './antigravity-profile-bridge'
import * as paths from './antigravity-profile-paths'
import { prepareAntigravityProfile } from './antigravity-profile-setup'

const dirs: string[] = []
const expectAbsent = (p: string) => expect(fs.lstat(p)).rejects.toMatchObject({ code: 'ENOENT' })
const readText = (p: string) => fs.readFile(p, 'utf8')
const enospc = () => Object.assign(new Error('No space left on device'), { code: 'ENOSPC' })
type PrepExtra = Omit<
  Parameters<typeof prepareAntigravityProfile>[0],
  'userDataDir' | 'accountId' | 'userHome' | 'platform'
>

async function makeEnv() {
  const root = await fs.mkdtemp(join(tmpdir(), 'agy-profile-rollback-'))
  dirs.push(root)
  const [userDataDir, userHome] = [join(root, 'user-data'), join(root, 'home')]
  const extGemini = join(userHome, '.gemini')
  const prep = (accountId: string, platform: NodeJS.Platform, extra?: PrepExtra) =>
    prepareAntigravityProfile({ userDataDir, accountId, userHome, platform, ...extra })
  const failManifest = (opts?: { persist?: boolean; before?: () => Promise<void> }) => {
    const orig = paths.writeDurableFile
    let failed = false
    vi.spyOn(paths, 'writeDurableFile').mockImplementation(async (target, data, mode) => {
      if ((opts?.persist && failed) || target.endsWith(bridge.BRIDGE_MANIFEST_FILE)) {
        failed = true
        await opts?.before?.()
        throw enospc()
      }
      return orig(target, data, mode)
    })
  }
  return { root, userDataDir, extGemini, prep, failManifest }
}

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(dirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })))
})

describe('antigravity-profile-manifest-rollback', () => {
  it('rolls back directory-to-file Windows transition on manifest ENOSPC so retry converges', async () => {
    const { extGemini, prep, failManifest } = await makeEnv()
    const extTopic = join(extGemini, 'skills', 'topic')
    await fs.mkdir(extTopic, { recursive: true })
    await fs.writeFile(join(extTopic, 'a.md'), '# a')
    const first = await prep('acct-dir-to-file', 'win32')
    expect(await readText(join(first.profileDir, 'skills', 'topic', 'a.md'))).toBe('# a')
    await fs.rm(extTopic, { recursive: true, force: true })
    await fs.writeFile(extTopic, 'B')
    failManifest()
    await expect(prep('acct-dir-to-file', 'win32')).rejects.toThrow('No space left on device')
    vi.restoreAllMocks()
    await expectAbsent(join(first.profileDir, 'skills', 'topic'))
    await fs.writeFile(extTopic, 'C')
    expect((await prep('acct-dir-to-file', 'win32')).warnings).toEqual([])
    expect(await readText(join(first.profileDir, 'skills', 'topic'))).toBe('C')
  })

  it('surfaces incomplete rollback when persistent ENOSPC also fails restoration', async () => {
    const { extGemini, prep, failManifest } = await makeEnv()
    await fs.mkdir(join(extGemini, 'config'), { recursive: true })
    await fs.writeFile(join(extGemini, 'config', 'hooks.json'), '{"v":1}')
    await prep('acct-persist-enospc', 'win32')
    await fs.writeFile(join(extGemini, 'config', 'hooks.json'), '{"v":2}')
    failManifest({ persist: true })
    await expect(prep('acct-persist-enospc', 'win32')).rejects.toThrow(
      /incomplete rollback.*config\/hooks\.json/i
    )
  })

  it.skipIf(process.platform === 'win32')(
    'rolls back newly published POSIX mirror links on manifest ENOSPC while preserving personal replacements',
    async () => {
      const { root, userDataDir, extGemini, prep, failManifest } = await makeEnv()
      await fs.mkdir(join(extGemini, 'skills'), { recursive: true })
      await fs.writeFile(join(extGemini, 'skills', 'a.md'), '# a')
      await fs.writeFile(join(extGemini, 'skills', 'b.md'), '# b')
      const personal = join(root, 'personal.md')
      await fs.writeFile(personal, '# personal')
      const dir = paths.antigravityProfileDir(userDataDir, 'acct-posix-rollback')
      const [linkA, linkB] = [join(dir, 'skills', 'a.md'), join(dir, 'skills', 'b.md')]
      failManifest({
        before: async () => {
          await fs.unlink(linkB)
          await fs.symlink(personal, linkB)
        }
      })
      await expect(prep('acct-posix-rollback', 'linux')).rejects.toThrow('No space left on device')
      vi.restoreAllMocks()
      await expectAbsent(linkA)
      expect(await fs.readlink(linkB)).toBe(personal)
      await fs.rm(join(extGemini, 'skills', 'a.md'))
      expect((await prep('acct-posix-rollback', 'linux')).warnings).toEqual([])
      await expectAbsent(linkA)
      expect(await fs.readlink(linkB)).toBe(personal)
    }
  )

  it('enforces rollback snapshot byte cap before mutating beyond the cap', async () => {
    const { extGemini, prep } = await makeEnv()
    const [payload, limits] = ['a'.repeat(500), { maxBytes: 1024 }]
    const write = (rel: string, data: string) =>
      fs.writeFile(join(extGemini, ...rel.split('/')), data)
    await fs.mkdir(join(extGemini, 'skills'), { recursive: true })
    await Promise.all([write('skills/a.md', payload), write('skills/b.md', payload)])
    const first = await prep('acct-rb-cap', 'win32', { mirrorLimits: limits })
    await fs.mkdir(join(extGemini, 'config', 'rules'), { recursive: true })
    await Promise.all([write('config/rules/r1.md', payload), write('config/rules/r2.md', payload)])
    await prep('acct-rb-cap', 'win32', { mirrorLimits: limits })
    await Promise.all(
      ['config/rules/r1.md', 'config/rules/r2.md', 'skills/a.md', 'skills/b.md'].map((r) =>
        write(r, 'x')
      )
    )
    await expect(prep('acct-rb-cap', 'win32', { mirrorLimits: limits })).rejects.toThrow(
      /rollback.*limit/i
    )
    expect(await readText(join(first.profileDir, 'skills', 'a.md'))).toBe(payload)
    expect(await readText(join(first.profileDir, 'skills', 'b.md'))).toBe(payload)
    expect((await prep('acct-rb-cap', 'win32', { maxRollbackBytes: 1024 })).warnings).toEqual([])
    expect(await readText(join(first.profileDir, 'skills', 'a.md'))).toBe('x')
    expect(await readText(join(first.profileDir, 'skills', 'b.md'))).toBe('x')
  })
})

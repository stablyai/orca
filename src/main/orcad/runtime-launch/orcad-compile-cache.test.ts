import { chmod, mkdir, mkdtemp, readdir, rm, symlink, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { enableOrcadCompileCache } from './orcad-compile-cache'

const SHA = '0123456789abcdef'.repeat(4)
const previous = process.env.ORCA_USER_DATA
let profile: string

beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), 'orcad-compile-cache-'))
  process.env.ORCA_USER_DATA = profile
})
afterEach(async () => {
  if (previous === undefined) {
    delete process.env.ORCA_USER_DATA
  } else {
    process.env.ORCA_USER_DATA = previous
  }
  await rm(profile, { recursive: true, force: true })
})

async function enabledDirectory(): Promise<string | null> {
  let enabled: string | null = null
  await enableOrcadCompileCache(
    '/opt/orca-server/orcad',
    SHA,
    {},
    {
      enableCompileCache: (directory) => (enabled = directory)
    }
  )
  return enabled
}

it.skipIf(process.platform === 'win32')(
  'runs no cached code from a folder another user could have planted',
  async () => {
    const root = join(profile, 'orcad-compile-cache')
    const build = join(root, '0123456789abcdef')
    await mkdir(join(profile, 'elsewhere'), { mode: 0o700 })
    await symlink(join(profile, 'elsewhere'), root)
    expect(await enabledDirectory()).toBeNull()

    await rm(root)
    expect(await enabledDirectory()).toBe(build)
    await chmod(build, 0o777)
    expect(await enabledDirectory()).toBeNull()
    await chmod(build, 0o700)
    await chmod(root, 0o777)
    expect(await enabledDirectory()).toBeNull()
  }
)

it('keeps only the three most recently launched builds', async () => {
  const root = join(profile, 'orcad-compile-cache')
  await mkdir(root, { mode: 0o700 })
  for (const [index, name] of ['oldest', 'older', 'newer', 'newest'].entries()) {
    await mkdir(join(root, name))
    await utimes(join(root, name), 1000 + index, 1000 + index)
  }
  await enabledDirectory()
  expect((await readdir(root)).sort()).toEqual(['0123456789abcdef', 'newer', 'newest'])
})

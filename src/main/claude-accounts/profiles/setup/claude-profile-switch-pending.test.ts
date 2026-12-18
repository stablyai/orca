import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import type * as NodeFs from 'node:fs'
import type * as NodeFsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { describeClaudeProfile } from '../claude-profile-paths'
import { provisionClaudeAccountProfile } from './claude-profile-setup'
import { claudeProfileSourceChanged } from './claude-profile-source'

// A link that cannot be removed, as a Windows junction held open by another process.
const blocked = vi.hoisted(() => ({ path: null as string | null }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFsPromises>()
  const refuse = (path: unknown): void => {
    if (path === blocked.path) {
      throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
    }
  }
  return {
    ...actual,
    unlink: async (path: string) => {
      refuse(path)
      return actual.unlink(path)
    },
    rmdir: async (path: string) => {
      refuse(path)
      return actual.rmdir(path)
    }
  }
})

// A new link that cannot be created, as a folder the account may not write.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFs>()
  return {
    ...actual,
    symlinkSync: (target: string, path: string, type?: NodeFs.symlink.Type) => {
      if (path === blocked.path) {
        throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
      }
      return actual.symlinkSync(target, path, type)
    }
  }
})

let root: string | undefined

afterEach(() => {
  blocked.path = null
  if (root) {
    rmSync(root, { recursive: true, force: true })
    root = undefined
  }
})

describe('Claude account folder switch', () => {
  function fixture() {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-claude-switch-pending-')))
    const userHome = join(root, 'home')
    const work = join(userHome, '.claude')
    const personal = join(userHome, '.claude-personal')
    mkdirSync(join(work, 'skills', 'work-skill'), { recursive: true })
    writeFileSync(join(work, 'settings.json'), JSON.stringify({ model: 'work' }))
    mkdirSync(join(personal, 'skills', 'personal-skill'), { recursive: true })
    writeFileSync(join(personal, 'settings.json'), JSON.stringify({ model: 'personal' }))
    const profile = describeClaudeProfile(join(root, 'data'), 'acct', {
      executionHostId: 'local',
      runtime: 'host'
    })
    const setUp = (accountConfigDir?: string) =>
      provisionClaudeAccountProfile({
        dataRoot: join(root!, 'data'),
        profile,
        userHome,
        accountConfigDir,
        installHooks: null
      })
    return { work, personal, home: profile.home, setUp }
  }

  it('keeps the switch unfinished while a link from the new folder could not be made', async () => {
    const { work, personal, home, setUp } = fixture()
    mkdirSync(join(personal, 'agents'), { recursive: true })
    expect((await setUp()).outcome).toBe('prepared')

    blocked.path = join(home, 'agents')
    expect(await setUp(personal)).toMatchObject({ outcome: 'prepared', switchPending: true })
    expect(await claudeProfileSourceChanged(home, personal, work)).toBe(true)

    blocked.path = null
    const retried = await setUp(personal)
    expect(retried.switchPending).toBeUndefined()
    expect(realpathSync(join(home, 'agents'))).toBe(join(personal, 'agents'))
  })

  it('reports the switch unfinished while a link into the old folder survives', async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'orca-claude-switch-pending-')))
    const userHome = join(root, 'home')
    const work = join(userHome, '.claude')
    const personal = join(userHome, '.claude-personal')
    mkdirSync(join(work, 'skills', 'work-skill'), { recursive: true })
    writeFileSync(join(work, 'settings.json'), JSON.stringify({ model: 'work' }))
    mkdirSync(join(personal, 'skills', 'personal-skill'), { recursive: true })
    writeFileSync(join(personal, 'settings.json'), JSON.stringify({ model: 'personal' }))
    const profile = describeClaudeProfile(join(root, 'data'), 'acct', {
      executionHostId: 'local',
      runtime: 'host'
    })
    const home = profile.home
    const setUp = (accountConfigDir?: string) =>
      provisionClaudeAccountProfile({
        dataRoot: join(root!, 'data'),
        profile,
        userHome,
        accountConfigDir,
        installHooks: null
      })
    const first = await setUp()
    expect(first.outcome).toBe('prepared')
    expect(first.switchPending).toBeUndefined()

    blocked.path = join(home, 'skills')
    expect(await setUp(personal)).toMatchObject({ outcome: 'prepared', switchPending: true })
    expect(realpathSync(join(home, 'skills'))).toBe(join(work, 'skills'))
    expect(await claudeProfileSourceChanged(home, personal, work)).toBe(true)

    blocked.path = null
    const retried = await setUp(personal)
    expect(retried.outcome).toBe('prepared')
    expect(retried.switchPending).toBeUndefined()
    expect(realpathSync(join(home, 'skills'))).toBe(join(personal, 'skills'))
    expect(await claudeProfileSourceChanged(home, personal, work)).toBe(false)
  })
})

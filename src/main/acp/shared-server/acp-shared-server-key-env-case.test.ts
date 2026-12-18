import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { acpCredentialStoreKey, acpSharedServerSpec } from './acp-shared-server-key'

const roots: string[] = []

afterEach(() => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

describe('ACP shared server key Windows env case sensitivity', () => {
  it('reads GEMINI_HOME and USERPROFILE case-insensitively on win32 in acpCredentialStoreKey', () => {
    const launchWithGeminiHome = {
      command: 'gemini',
      args: [],
      cwd: 'C:\\repo',
      env: { gemini_home: 'C:\\Users\\Dev\\.gemini-custom\\' }
    }
    expect(acpCredentialStoreKey(launchWithGeminiHome, undefined, 'win32')).toBe(
      'c:\\users\\dev\\.gemini-custom'
    )
    expect(acpCredentialStoreKey(launchWithGeminiHome, undefined, 'linux')).toBe('C:\\repo')

    const launchWithUserProfile = {
      command: 'gemini',
      args: [],
      cwd: 'C:\\repo',
      env: { UserProfile: 'C:\\Users\\Dev\\' }
    }
    expect(acpCredentialStoreKey(launchWithUserProfile, undefined, 'win32')).toBe('c:\\users\\dev')
    expect(acpCredentialStoreKey(launchWithUserProfile, undefined, 'linux')).toBe('C:\\repo')
  })

  it('resolves sharedServerCwd from case-varied UserProfile on win32', async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    const home = mkdtempSync(join(tmpdir(), 'orca-acp-shared-home-'))
    const worktree = mkdtempSync(join(tmpdir(), 'orca-acp-shared-wt-'))
    roots.push(home, worktree)

    const spec = await acpSharedServerSpec({
      launch: {
        command: 'gemini',
        args: [],
        cwd: worktree,
        env: { UserProfile: home }
      }
    })

    expect(spec.launch.cwd).toBe(home)
  })
})

import { lstatSync, mkdirSync, mkdtempSync, readdirSync } from 'node:fs'
import { readdir, readFile, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildAgentPromptPasteBytes } from '../../../../shared/agent-launch/startup/agent-prompt-injection'
import { removeTreeSync } from '../../../../shared/file-write/windows-transient-lock-removal'
import {
  loadWindowsSecurity,
  type WindowsSecurity
} from '../../../../shared/secure-storage/windows-security-addon'
import { prepareWindowsAntigravityPromptWrite } from './windows-antigravity-prompt-file'

const describeOnWindows = process.platform === 'win32' ? describe : describe.skip

describeOnWindows('Windows Antigravity prompt file real NTFS ACL boundary', () => {
  let addon: WindowsSecurity['addon']
  let sid: string
  let root: string

  const daclOf = (path: string) => addon.getDaclAces(path)
  const sidsOf = (path: string) => (daclOf(path)?.aces ?? []).map((ace) => ace.sid).sort()
  const ownerPrincipals = () => ['S-1-5-18', 'S-1-5-32-544', sid].sort()

  const nativeWinAgyPty = {
    connectionId: null,
    isWsl: false,
    wslDistro: null,
    worktreeId: 'repo-1::C:\\Users\\alice\\repo',
    foregroundAgent: null,
    launchAgent: 'antigravity' as const,
    launchCommandAgent: null
  }

  function unlockTree(path: string): void {
    try {
      addon.setDaclSddl(path, `D:P(A;OICI;FA;;;${sid})`)
    } catch {
      return
    }
    if (lstatSync(path).isDirectory()) {
      for (const name of readdirSync(path)) {
        unlockTree(join(path, name))
      }
    }
  }

  beforeAll(() => {
    const loaded = loadWindowsSecurity()
    if ('error' in loaded) {
      throw new Error(`the windows-security addon did not load: ${loaded.error}`)
    }
    addon = loaded.addon
    sid = loaded.userSid
    root = mkdtempSync(join(tmpdir(), 'orca-win-agy-acl-'))
    // Inherit a broad foreign rule into children so hardening must strip it on real NTFS.
    addon.grantAccess(root, 'S-1-1-0', 0x1200a9, { inheritable: true, replace: false })
  })

  afterAll(() => {
    if (root) {
      unlockTree(root)
      removeTreeSync(root)
    }
  })

  it('creates the prompt directory and file with protected owner-only NTFS DACLs and rejects junctions', async () => {
    const promptDir = join(root, 'prompts')
    const longPrompt = 'secret prompt '.repeat(400)
    const resolved = await prepareWindowsAntigravityPromptWrite({
      platform: 'win32',
      pty: nativeWinAgyPty,
      pastePayload: buildAgentPromptPasteBytes(longPrompt),
      prompt: longPrompt,
      inputKind: 'orchestration',
      directory: promptDir
    })

    expect(resolved.filePath).toBeTruthy()
    expect(await readFile(resolved.filePath!, 'utf8')).toBe(longPrompt)
    expect(daclOf(promptDir)?.protected).toBe(true)
    expect(sidsOf(promptDir)).toEqual(ownerPrincipals())
    expect(daclOf(resolved.filePath!)?.protected).toBe(true)
    expect(sidsOf(resolved.filePath!)).toEqual(ownerPrincipals())

    const junctionTarget = join(root, 'junction-target')
    const junctionDir = join(root, 'junction-prompts')
    mkdirSync(junctionTarget)
    await symlink(junctionTarget, junctionDir, 'junction')
    await expect(
      prepareWindowsAntigravityPromptWrite({
        platform: 'win32',
        pty: nativeWinAgyPty,
        pastePayload: buildAgentPromptPasteBytes(longPrompt),
        prompt: longPrompt,
        inputKind: 'orchestration',
        directory: junctionDir
      })
    ).rejects.toThrow('windows_antigravity_prompt_directory_not_directory')
    expect(await readdir(junctionTarget)).toEqual([])
  })
})

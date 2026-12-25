import { mkdir, mkdtemp, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildAgentPromptPasteBytes } from '../../../../shared/agent-launch/startup/agent-prompt-injection'
import { setSecurePathHardeningReporter } from '../../../../shared/secure-storage/secure-path-hardening-report'
import {
  resetWindowsSecurityLoadForTests,
  setWindowsSecurityForTests
} from '../../../../shared/secure-storage/windows-security-addon'
import {
  createFakeWindowsSecurity,
  FAKE_USER_SID
} from '../../../../shared/secure-storage/windows-security-addon.test-fixture'
import { buildDispatchPreamble } from '../../orchestration/workers/launch/worker-dispatch-preamble'
import {
  prepareWindowsAntigravityPromptWrite,
  sweepStaleWindowsAntigravityPromptFiles,
  WINDOWS_ANTIGRAVITY_PROMPT_STALE_MS
} from './windows-antigravity-prompt-file'
import { cancelScheduledWindowsAntigravityPromptSweep } from './windows-antigravity-prompt-file-tracker'

const tempDirs: string[] = []
const createdFiles: string[] = []

afterEach(async () => {
  cancelScheduledWindowsAntigravityPromptSweep()
  vi.useRealTimers()
  resetWindowsSecurityLoadForTests()
  setSecurePathHardeningReporter(null)
  while (createdFiles.length > 0) {
    const file = createdFiles.pop()
    if (file) {
      await rm(file, { force: true }).catch(() => undefined)
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined)
    }
  }
})

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-win-agy-prompt-'))
  tempDirs.push(dir)
  return dir
}

function makeNativeWindowsAntigravityPty(
  overrides: Partial<{
    connectionId: string | null
    isWsl: boolean | null
    wslDistro: string | null
    worktreeId: string
    foregroundAgent: 'antigravity' | 'claude' | 'codex' | null
    launchAgent: 'antigravity' | 'claude' | 'codex' | null
    launchCommandAgent: 'antigravity' | 'claude' | 'codex' | null
  }> = {}
) {
  return {
    connectionId: null,
    isWsl: false,
    wslDistro: null,
    worktreeId: 'repo-1::C:\\Users\\alice\\repo',
    foregroundAgent: null,
    launchAgent: 'antigravity' as const,
    launchCommandAgent: null,
    ...overrides
  }
}

function makeUnicodeBrief(targetUtf16Units: number): string {
  const preamble = buildDispatchPreamble({
    taskId: 'task_53937',
    dispatchId: 'ctx_53937',
    taskSpec: '한국어 작업 지시서 🚀 Verify Windows Antigravity brief delivery.\n',
    coordinatorHandle: 'term_coord',
    workerHandle: 'term_worker',
    runsOnNativeWindows: true
  })
  if (preamble.length >= targetUtf16Units) {
    return preamble.slice(0, targetUtf16Units)
  }
  const unit = '가나다라마바사😀1234567890\n'
  const repeatCount = Math.ceil((targetUtf16Units - preamble.length) / unit.length)
  const padded = `${preamble}${unit.repeat(repeatCount)}`
  // Avoid splitting a trailing UTF-16 surrogate pair at the slice boundary.
  const sliced = padded.slice(0, targetUtf16Units)
  const lastCode = sliced.charCodeAt(sliced.length - 1)
  return lastCode >= 0xd800 && lastCode <= 0xdbff ? `${sliced.slice(0, -1)}x` : sliced
}

describe('windows antigravity prompt file offload', () => {
  it('cleans up the staged file when aborted before returning and sweeps only stale prompt files', async () => {
    const dir = await makeTempDir()
    const abort = new AbortController()
    abort.abort()
    const longPrompt = 'x'.repeat(5_000)

    await expect(
      prepareWindowsAntigravityPromptWrite({
        platform: 'win32',
        pty: makeNativeWindowsAntigravityPty(),
        pastePayload: buildAgentPromptPasteBytes(longPrompt),
        prompt: longPrompt,
        inputKind: 'orchestration',
        signal: abort.signal,
        directory: dir
      })
    ).rejects.toThrow('request_aborted')
    expect(await readdir(dir)).toEqual([])

    const staleFile = join(dir, 'prompt-stale.md')
    const freshFile = join(dir, 'prompt-fresh.md')
    const unrelatedFile = join(dir, 'notes.txt')
    await writeFile(staleFile, 'old', 'utf8')
    await writeFile(freshFile, 'new', 'utf8')
    await writeFile(unrelatedFile, 'keep', 'utf8')
    const now = 1_750_000_000_000
    const oldTime = new Date(now - WINDOWS_ANTIGRAVITY_PROMPT_STALE_MS - 60_000)
    const freshTime = new Date(now - 60_000)
    await utimes(staleFile, oldTime, oldTime)
    await utimes(freshFile, freshTime, freshTime)
    await utimes(unrelatedFile, oldTime, oldTime)

    await sweepStaleWindowsAntigravityPromptFiles({ directory: dir, now })
    expect((await readdir(dir)).sort()).toEqual(['notes.txt', 'prompt-fresh.md'])
  })

  it('creates prompt files atomically with owner-only Windows DACLs, fails closed on ACL errors, and rejects symlinked directories', async () => {
    setSecurePathHardeningReporter(() => {})
    const fake = createFakeWindowsSecurity()
    setWindowsSecurityForTests(fake)

    const longBrief = makeUnicodeBrief(5_000)
    const rawPaste = buildAgentPromptPasteBytes(longBrief)

    const okDir = await makeTempDir()
    const resolved = await prepareWindowsAntigravityPromptWrite({
      platform: 'win32',
      pty: makeNativeWindowsAntigravityPty(),
      pastePayload: rawPaste,
      prompt: longBrief,
      inputKind: 'orchestration',
      directory: okDir
    })
    expect(resolved.filePath).toBeTruthy()
    expect(fake.dacls.get(okDir)).toBe(
      `D:P(A;OICI;FA;;;S-1-5-18)(A;OICI;FA;;;S-1-5-32-544)(A;OICI;FA;;;${FAKE_USER_SID})`
    )
    expect(fake.callsFor('create', resolved.filePath!)).toHaveLength(1)
    expect(fake.dacls.get(resolved.filePath!)).toBe(
      `D:P(A;;FA;;;S-1-5-18)(A;;FA;;;S-1-5-32-544)(A;;FA;;;${FAKE_USER_SID})`
    )

    // Unrestrictable directory: fail closed without writing any prompt file.
    const blockedDir = await makeTempDir()
    fake.failing.add(blockedDir)
    await expect(
      prepareWindowsAntigravityPromptWrite({
        platform: 'win32',
        pty: makeNativeWindowsAntigravityPty(),
        pastePayload: rawPaste,
        prompt: longBrief,
        inputKind: 'orchestration',
        directory: blockedDir
      })
    ).rejects.toThrow('windows_antigravity_prompt_directory_acl_failed')
    expect(await readdir(blockedDir)).toEqual([])

    // File whose DACL verification fails (e.g. filesystem drops descriptor): fail closed and remove file.
    const droppedDaclDir = await makeTempDir()
    const origCreate = fake.createFileWithDacl
    fake.createFileWithDacl = (addonPath, sddl, data, strict) => {
      origCreate(addonPath, sddl, data, strict)
      fake.dacls.set(
        addonPath.startsWith('\\\\?\\') ? addonPath.slice(4) : addonPath,
        'D:AI(A;;FA;;;WD)'
      )
    }
    await expect(
      prepareWindowsAntigravityPromptWrite({
        platform: 'win32',
        pty: makeNativeWindowsAntigravityPty(),
        pastePayload: rawPaste,
        prompt: longBrief,
        inputKind: 'orchestration',
        directory: droppedDaclDir
      })
    ).rejects.toThrow('windows_antigravity_prompt_file_acl_failed')
    expect(await readdir(droppedDaclDir)).toEqual([])
    fake.createFileWithDacl = origCreate

    // Symlinked prompt directory: refuse to follow it.
    const symlinkParent = await makeTempDir()
    const targetDir = join(symlinkParent, 'target')
    const linkDir = join(symlinkParent, 'link')
    await mkdir(targetDir)
    await symlink(targetDir, linkDir)
    await expect(
      prepareWindowsAntigravityPromptWrite({
        platform: 'win32',
        pty: makeNativeWindowsAntigravityPty(),
        pastePayload: rawPaste,
        prompt: longBrief,
        inputKind: 'orchestration',
        directory: linkDir
      })
    ).rejects.toThrow('windows_antigravity_prompt_directory_not_directory')
    expect(await readdir(targetDir)).toEqual([])
  })
})

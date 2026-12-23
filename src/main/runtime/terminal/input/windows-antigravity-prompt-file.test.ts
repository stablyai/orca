import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  utimes,
  writeFile
} from 'node:fs/promises'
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
import { OrcaRuntimeService } from '../../orca-runtime'
import { buildDispatchPreamble } from '../../orchestration/workers/launch/worker-dispatch-preamble'
import {
  prepareWindowsAntigravityPromptWrite,
  shouldOffloadWindowsAntigravityPrompt,
  sweepStaleWindowsAntigravityPromptFiles,
  WINDOWS_ANTIGRAVITY_PASTE_MAX_UTF16_UNITS,
  WINDOWS_ANTIGRAVITY_PROMPT_STALE_MS
} from './windows-antigravity-prompt-file'
import {
  cancelScheduledWindowsAntigravityPromptSweep,
  resolveWindowsAntigravityPromptDirectories,
  scheduleWindowsAntigravityPromptSweep,
  WindowsAntigravityPromptFileTracker
} from './windows-antigravity-prompt-file-tracker'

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

class PlatformPinnedRuntime extends OrcaRuntimeService {
  constructor(private readonly hostPlatform: NodeJS.Platform) {
    super()
  }

  protected override getPtyWriteHostPlatform(): NodeJS.Platform {
    return this.hostPlatform
  }

  setupAntigravityPty(
    ptyId: string,
    worktreeId: string,
    status?: 'working' | 'idle' | null
  ): string {
    this.registerPty(ptyId, worktreeId)
    const pty = this.ptysById.get(ptyId)
    if (!pty) {
      throw new Error(`Missing PTY ${ptyId}`)
    }
    pty.launchAgent = 'antigravity'
    if (status !== undefined) {
      pty.lastAgentStatus = status
    }
    return this.issuePtyHandle(pty)
  }
}

describe('windows antigravity prompt file offload', () => {
  it.each([4_000, 4_096, 5_000, 10_500])(
    'offloads %i UTF-16 unit Unicode/Korean/emoji briefs to a file on native win32',
    async (utf16Units) => {
      const dir = await makeTempDir()
      const brief = makeUnicodeBrief(utf16Units)
      expect(brief.length).toBe(utf16Units)
      const rawPaste = buildAgentPromptPasteBytes(brief)

      const resolved = await prepareWindowsAntigravityPromptWrite({
        platform: 'win32',
        pty: makeNativeWindowsAntigravityPty(),
        pastePayload: rawPaste,
        prompt: brief,
        inputKind: 'orchestration',
        directory: dir
      })

      expect(resolved.filePath).not.toBeNull()
      expect(resolved.pastePayload.length).toBeLessThanOrEqual(
        WINDOWS_ANTIGRAVITY_PASTE_MAX_UTF16_UNITS
      )
      expect(resolved.pastePayload).toContain(`"${resolved.filePath}"`)
      expect(resolved.pastePayload.startsWith('\x1b[200~')).toBe(true)
      expect(resolved.pastePayload.endsWith('\x1b[201~')).toBe(true)
      expect(resolved.pasteByteLength).toBe(Buffer.byteLength(resolved.pastePayload, 'utf8'))
      expect(await readFile(resolved.filePath!, 'utf8')).toBe(brief)
    }
  )

  it('measures UTF-16 code units (emoji surrogate pairs trigger; short Korean stays inline)', async () => {
    const dir = await makeTempDir()
    const emojiPrompt = '😀'.repeat(2_000)
    expect(emojiPrompt.length).toBe(4_000)
    const emojiResolved = await prepareWindowsAntigravityPromptWrite({
      platform: 'win32',
      pty: makeNativeWindowsAntigravityPty(),
      pastePayload: buildAgentPromptPasteBytes(emojiPrompt),
      prompt: emojiPrompt,
      inputKind: 'orchestration',
      directory: dir
    })
    expect(emojiResolved.filePath).not.toBeNull()
    expect(await readFile(emojiResolved.filePath!, 'utf8')).toBe(emojiPrompt)

    // 1,500 Korean chars = 4,500 UTF-8 bytes, but only 1,500 UTF-16 units (< 4,000).
    const shortKorean = '한'.repeat(1_500)
    expect(Buffer.byteLength(shortKorean, 'utf8')).toBe(4_500)
    const shortKoreanPaste = buildAgentPromptPasteBytes(shortKorean)
    const shortResolved = await prepareWindowsAntigravityPromptWrite({
      platform: 'win32',
      pty: makeNativeWindowsAntigravityPty(),
      pastePayload: shortKoreanPaste,
      prompt: shortKorean,
      inputKind: 'orchestration',
      directory: dir
    })
    expect(shortResolved.filePath).toBeNull()
    expect(shortResolved.pastePayload).toBe(shortKoreanPaste)
  })

  it('keeps exact-threshold short Windows briefs inline and never touches macOS/Linux/WSL/SSH/other agents', async () => {
    const dir = await makeTempDir()
    const exactLimitPrompt = 'a'.repeat(WINDOWS_ANTIGRAVITY_PASTE_MAX_UTF16_UNITS - 12)
    const exactLimitPaste = buildAgentPromptPasteBytes(exactLimitPrompt)
    expect(exactLimitPaste.length).toBe(WINDOWS_ANTIGRAVITY_PASTE_MAX_UTF16_UNITS)

    const longPrompt = 'a'.repeat(6_000)
    const longPaste = buildAgentPromptPasteBytes(longPrompt)

    expect(
      shouldOffloadWindowsAntigravityPrompt({
        platform: 'win32',
        pty: makeNativeWindowsAntigravityPty(),
        pastePayload: exactLimitPaste,
        prompt: exactLimitPrompt
      })
    ).toBe(false)

    for (const scenario of [
      { platform: 'darwin' as const, pty: makeNativeWindowsAntigravityPty() },
      { platform: 'linux' as const, pty: makeNativeWindowsAntigravityPty() },
      { platform: 'win32' as const, pty: makeNativeWindowsAntigravityPty({ isWsl: true }) },
      {
        platform: 'win32' as const,
        pty: makeNativeWindowsAntigravityPty({ isWsl: null, wslDistro: 'Ubuntu' })
      },
      {
        platform: 'win32' as const,
        pty: makeNativeWindowsAntigravityPty({
          isWsl: null,
          worktreeId: 'repo-1::\\\\wsl.localhost\\Ubuntu\\home\\alice\\repo'
        })
      },
      {
        platform: 'win32' as const,
        pty: makeNativeWindowsAntigravityPty({ connectionId: 'ssh-win-1' })
      },
      {
        platform: 'win32' as const,
        pty: makeNativeWindowsAntigravityPty({ launchAgent: 'claude' })
      },
      {
        platform: 'win32' as const,
        pty: makeNativeWindowsAntigravityPty({
          launchAgent: 'antigravity',
          foregroundAgent: 'claude'
        })
      }
    ]) {
      expect(
        shouldOffloadWindowsAntigravityPrompt({
          platform: scenario.platform,
          pty: scenario.pty,
          pastePayload: longPaste,
          prompt: longPrompt
        })
      ).toBe(false)
    }

    // Manually launched agy detected via foregroundAgent still offloads on native win32.
    expect(
      shouldOffloadWindowsAntigravityPrompt({
        platform: 'win32',
        pty: makeNativeWindowsAntigravityPty({
          launchAgent: null,
          foregroundAgent: 'antigravity'
        }),
        pastePayload: longPaste,
        prompt: longPrompt
      })
    ).toBe(true)

    expect(await readdir(dir)).toEqual([])
  })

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

  it('routes long Windows Antigravity briefs through a pointer file in OrcaRuntimeService and keeps macOS inline', async () => {
    const longBrief = makeUnicodeBrief(6_000)

    const winRuntime = new PlatformPinnedRuntime('win32')
    const winWrites: string[] = []
    winRuntime.setPtyController({
      write: (_ptyId, data) => {
        winWrites.push(data)
        return true
      },
      kill: () => true,
      getForegroundProcess: async () => 'agy',
      getSize: () => ({ cols: 120, rows: 35 })
    })
    const winHandle = winRuntime.setupAntigravityPty('pty-win', 'repo-1::C:\\Users\\alice\\repo')
    try {
      const sent = await winRuntime.sendTerminalAgentPrompt(winHandle, longBrief, {
        inputKind: 'orchestration',
        acceptQueued: true,
        observationTimeoutMs: 0,
        requestId: 'req-win-53937',
        composerReady: true
      })
      expect(winWrites).toHaveLength(2)
      const [pasted, submit] = winWrites
      expect(submit).toBe('\r')
      expect(pasted.length).toBeLessThanOrEqual(WINDOWS_ANTIGRAVITY_PASTE_MAX_UTF16_UNITS)
      expect(sent.bytesWritten).toBe(Buffer.byteLength(pasted, 'utf8') + 1)

      const match = pasted.match(/saved to "([^"]+)"/)
      expect(match?.[1]).toBeTruthy()
      const stagedPath = match![1]
      createdFiles.push(stagedPath)
      expect(await readFile(stagedPath, 'utf8')).toBe(longBrief)
      await winRuntime.onPtyExit('pty-win', 0)
      await expect
        .poll(async () =>
          stat(stagedPath).then(
            () => true,
            () => false
          )
        )
        .toBe(false)
    } finally {
      await winRuntime.onPtyExit('pty-win', 0)
    }

    const failedWinRuntime = new PlatformPinnedRuntime('win32')
    failedWinRuntime.setPtyController({
      write: () => false,
      kill: () => true,
      getForegroundProcess: async () => 'agy',
      getSize: () => ({ cols: 120, rows: 35 })
    })
    const failedHandle = failedWinRuntime.setupAntigravityPty(
      'pty-win-fail',
      'repo-1::C:\\Users\\alice\\repo'
    )
    const promptDir = resolveWindowsAntigravityPromptDirectories().primary
    const beforeFiles = new Set(await readdir(promptDir).catch(() => []))
    try {
      await expect(
        failedWinRuntime.sendTerminalAgentPrompt(failedHandle, longBrief, {
          inputKind: 'orchestration',
          acceptQueued: true,
          observationTimeoutMs: 0,
          requestId: 'req-win-fail-53937',
          composerReady: true
        })
      ).rejects.toThrow('terminal_not_writable')
      await expect
        .poll(async () =>
          (await readdir(promptDir).catch(() => [])).filter((file) => !beforeFiles.has(file))
        )
        .toEqual([])
    } finally {
      await failedWinRuntime.onPtyExit('pty-win-fail', 0)
    }

    const macRuntime = new PlatformPinnedRuntime('darwin')
    const macWrites: string[] = []
    macRuntime.setPtyController({
      write: (_ptyId, data) => {
        macWrites.push(data)
        return true
      },
      kill: () => true,
      getForegroundProcess: async () => 'agy',
      getSize: () => ({ cols: 120, rows: 35 })
    })
    const macHandle = macRuntime.setupAntigravityPty('pty-mac', 'repo-1::/Users/alice/repo')
    try {
      const sent = await macRuntime.sendTerminalAgentPrompt(macHandle, longBrief, {
        inputKind: 'orchestration',
        acceptQueued: true,
        observationTimeoutMs: 0,
        requestId: 'req-mac-53937',
        composerReady: true
      })
      expect(macWrites).toEqual([buildAgentPromptPasteBytes(longBrief), '\r'])
      expect(sent.bytesWritten).toBe(Buffer.byteLength(macWrites[0], 'utf8') + 1)
    } finally {
      await macRuntime.onPtyExit('pty-mac', 0)
    }
  })

  it('keeps prompts sent while agy is already working past the 2-minute grace and shortens retention only on turn start', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const longBrief = makeUnicodeBrief(5_000)

    const runtime = new PlatformPinnedRuntime('win32')
    const writes: string[] = []
    runtime.setPtyController({
      write: (_ptyId, data) => {
        writes.push(data)
        if (data === '\r') {
          // Existing-turn output satisfies legacy delivery without proving the new turn started.
          runtime.onPtyData('pty-win-working', 'continuing previous turn...\n', Date.now())
        }
        return true
      },
      kill: () => true,
      getForegroundProcess: async () => 'agy',
      getSize: () => ({ cols: 120, rows: 35 })
    })
    const handle = runtime.setupAntigravityPty(
      'pty-win-working',
      'repo-1::C:\\Users\\alice\\repo',
      'working'
    )

    try {
      let sendDone = false
      const sendPromise = runtime
        .sendTerminalAgentPrompt(handle, longBrief, {
          inputKind: 'driving',
          composerReady: true
        })
        .finally(() => {
          sendDone = true
        })
      while (!sendDone) {
        await new Promise<void>((resolve) => setImmediate(resolve))
        await vi.advanceTimersByTimeAsync(250)
      }
      await sendPromise
      const queuedPath = writes[0]?.match(/saved to "([^"]+)"/)?.[1]
      expect(queuedPath).toBeTruthy()
      createdFiles.push(queuedPath!)

      // 2 minutes later, the queued prompt must still exist because only prior-turn output was seen.
      await vi.advanceTimersByTimeAsync(2 * 60 * 1000)
      expect(await readFile(queuedPath!, 'utf8')).toBe(longBrief)

      // Once the 1-hour cap expires, the queued prompt is removed even if the PTY stays open.
      await vi.advanceTimersByTimeAsync(60 * 60 * 1000)
      vi.useRealTimers()
      await expect
        .poll(async () =>
          stat(queuedPath!).then(
            () => true,
            () => false
          )
        )
        .toBe(false)
    } finally {
      vi.useRealTimers()
      await runtime.onPtyExit('pty-win-working', 0)
    }

    // Direct tracker check: markTurnStarted tightens retention to the 2-minute consumed grace window.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const dir = await makeTempDir()
    const startedFile = join(dir, 'prompt-started.md')
    await writeFile(startedFile, 'started', 'utf8')
    const tracker = new WindowsAntigravityPromptFileTracker()
    tracker.track('pty-started', startedFile)
    tracker.markTurnStarted(startedFile)
    await vi.advanceTimersByTimeAsync(2 * 60 * 1000)
    vi.useRealTimers()
    await expect
      .poll(async () =>
        stat(startedFile).then(
          () => true,
          () => false
        )
      )
      .toBe(false)
  })

  it('re-sweeps stale prompt files across later passes in the same process past the 1-hour TTL', async () => {
    const dir = await makeTempDir()
    const baseNow = 1_800_000_000_000
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: baseNow })

    const firstOrphan = join(dir, 'prompt-sta-22029-first-orphan.md')
    await writeFile(firstOrphan, 'first stale secret', 'utf8')
    const firstMtime = new Date(baseNow - 65 * 60 * 1000)
    await utimes(firstOrphan, firstMtime, firstMtime)

    scheduleWindowsAntigravityPromptSweep({ directories: [dir], force: true })
    await vi.advanceTimersByTimeAsync(10)
    vi.useRealTimers()
    await expect
      .poll(async () =>
        stat(firstOrphan).then(
          () => true,
          () => false
        )
      )
      .toBe(false)

    // Advance 65 minutes in the same process: far under the old 24h TTL, past the 1h TTL & sweep throttle.
    const secondNow = baseNow + 65 * 60 * 1000
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'], now: secondNow })
    const lateOrphan = join(dir, 'prompt-sta-22029-late-orphan.md')
    await writeFile(lateOrphan, 'stale secret prompt', 'utf8')
    const staleMtime = new Date(secondNow - 65 * 60 * 1000)
    await utimes(lateOrphan, staleMtime, staleMtime)

    scheduleWindowsAntigravityPromptSweep({ directories: [dir] })
    await vi.advanceTimersByTimeAsync(10)
    vi.useRealTimers()

    await expect
      .poll(async () =>
        stat(lateOrphan).then(
          () => true,
          () => false
        )
      )
      .toBe(false)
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

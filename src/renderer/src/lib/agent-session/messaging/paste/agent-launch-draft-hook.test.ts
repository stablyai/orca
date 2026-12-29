// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runTerminalPtyInputTransaction } from '@/lib/terminal/input/terminal-pty-input-transaction'
import {
  beginOwnershipReleaseHold,
  clearOwnershipReleaseHoldForPty,
  clearPtyDetachedFromWindow,
  markPtyDetachedFromWindow
} from '@/runtime/window-ownership/pty-ownership-release-hold'
import { evaluateLaunchDraftBeforePaste } from './agent-launch-draft-hook'
import { sendFollowupPromptWhenAgentReady } from './agent-followup-delivery'
import { pasteDraftToAgentPtyWhenReady } from './agent-paste-draft'

const mocks = vi.hoisted(() => ({
  inspectRuntimeTerminalProcess: vi.fn(),
  evaluateDraftHook: vi.fn(),
  sendRuntimePtyInputVerified: vi.fn(),
  waitForAgentDraftInputReady: vi.fn()
}))

vi.mock('@/runtime/hosted-terminals/inspection/runtime-terminal-process-inspection', () => ({
  inspectRuntimeTerminalProcess: (...args: unknown[]) =>
    mocks.inspectRuntimeTerminalProcess(...args)
}))

vi.mock('@/runtime/hosted-terminals/input/runtime-terminal-verified-input', () => ({
  sendRuntimePtyInputVerified: (...args: unknown[]) => mocks.sendRuntimePtyInputVerified(...args)
}))

vi.mock('./agent-draft-readiness', () => ({
  waitForAgentDraftInputReady: (...args: unknown[]) => mocks.waitForAgentDraftInputReady(...args)
}))

function observedForeground(
  ptyId: string,
  foregroundKind: 'shell' | 'non-shell',
  processName: string,
  verifiedKey?: string
) {
  return {
    foregroundObservation: {
      ptyId,
      ptyIncarnationId: 'inc-1',
      authorityGeneration: 'gen-1',
      observationEpoch: 1,
      capturedAgeMs: 4,
      verdict: 'observed',
      source: 'pty-master',
      foregroundKind,
      processName,
      ...(verifiedKey
        ? { verifiedForegroundAgent: 'step', verifiedForegroundProcessKey: verifiedKey }
        : {})
    }
  }
}

function stepInspection(key: string) {
  return {
    foregroundProcess: 'step',
    verifiedForegroundAgent: 'step',
    verifiedForegroundProcessKey: key,
    hasChildProcesses: true
  }
}

function writtenBytes(): unknown[] {
  return mocks.sendRuntimePtyInputVerified.mock.calls.map((call) => call[1])
}

beforeEach(() => {
  mocks.inspectRuntimeTerminalProcess.mockReset()
  mocks.evaluateDraftHook.mockReset()
  mocks.sendRuntimePtyInputVerified.mockReset()
  mocks.waitForAgentDraftInputReady.mockReset()
  mocks.sendRuntimePtyInputVerified.mockResolvedValue(true)
  mocks.waitForAgentDraftInputReady.mockResolvedValue(true)
  mocks.evaluateDraftHook.mockResolvedValue({
    allowed: true,
    text: 'echo run-me',
    enter: true
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stubs only the pty hook surface read by evaluateLaunchDraftBeforePaste.
  window.api = {
    pty: {
      evaluateDraftHook: (...args: unknown[]) => mocks.evaluateDraftHook(...args)
    }
  } as unknown as typeof window.api
})

afterEach(() => {
  vi.useRealTimers()
})

describe('evaluateLaunchDraftBeforePaste hook-added Enter guard', () => {
  it('refuses draft and Enter when foreground proves an exited shell', async () => {
    mocks.inspectRuntimeTerminalProcess.mockResolvedValue(
      observedForeground('pty-local-1', 'shell', 'zsh')
    )

    const result = await evaluateLaunchDraftBeforePaste({
      ptyId: 'pty-local-1',
      content: 'echo run-me',
      inputKind: 'launch',
      submit: false
    })

    expect(result).toEqual({ allowed: false })
  })

  it('withholds hook-added Enter when foreground observation is unverifiable (Windows/SSH/old_host)', async () => {
    mocks.inspectRuntimeTerminalProcess.mockResolvedValue({
      foregroundProcess: null,
      hasChildProcesses: false,
      verdict: 'unverifiable',
      reason: 'old_host'
    })

    const result = await evaluateLaunchDraftBeforePaste({
      ptyId: 'ssh:conn-1:pty-1',
      content: 'echo run-me',
      inputKind: 'launch',
      submit: false
    })

    expect(result).toEqual({ allowed: true, text: 'echo run-me', submit: false })
  })

  it('refuses Enter-only hook rewrite on unproven foreground so nothing is written', async () => {
    mocks.evaluateDraftHook.mockResolvedValue({
      allowed: true,
      text: '',
      enter: true
    })

    const result = await evaluateLaunchDraftBeforePaste({
      ptyId: 'remote:env-1:term-1',
      content: 'draft',
      inputKind: 'launch',
      submit: false
    })

    expect(result).toEqual({ allowed: false })
  })

  it('allows hook-added Enter when fresh foreground observation confirms a non-shell process', async () => {
    mocks.inspectRuntimeTerminalProcess.mockResolvedValue(
      observedForeground('pty-local-1', 'non-shell', 'claude')
    )

    const result = await evaluateLaunchDraftBeforePaste({
      ptyId: 'pty-local-1',
      content: 'fix the bug',
      inputKind: 'launch',
      submit: false
    })

    expect(result).toMatchObject({ allowed: true, text: 'echo run-me', submit: true })
    if (result.allowed) {
      expect(typeof result.confirmSubmit).toBe('function')
    }
  })

  it('withholds Enter and reports pasted=true if the agent exits during the post-paste delay', async () => {
    vi.useFakeTimers()
    mocks.inspectRuntimeTerminalProcess
      .mockResolvedValueOnce(observedForeground('pty-local-1', 'non-shell', 'claude'))
      .mockResolvedValueOnce(observedForeground('pty-local-1', 'shell', 'zsh'))

    const pending = pasteDraftToAgentPtyWhenReady({
      ptyId: 'pty-local-1',
      content: 'echo run-me',
      agent: 'claude',
      submit: false,
      forcePaste: true
    })

    await vi.runAllTimersAsync()
    await expect(pending).resolves.toBe(true)
    const written = mocks.sendRuntimePtyInputVerified.mock.calls.map((call) => call[1])
    expect(written).toEqual(['\x1b[200~echo run-me\x1b[201~'])
  })
})

describe('Step Code draft paste foreground verification', () => {
  it('rejects scanned-ready Step paste for Smallstep or missing inspection, then accepts verified Step', async () => {
    mocks.evaluateDraftHook.mockResolvedValue({
      allowed: true,
      text: 'echo run-me',
      enter: false
    })
    mocks.inspectRuntimeTerminalProcess.mockResolvedValueOnce({
      foregroundProcess: 'step',
      verifiedForegroundAgent: null,
      hasChildProcesses: true
    })
    await expect(
      pasteDraftToAgentPtyWhenReady({
        ptyId: 'pty-local-1',
        content: 'do not paste into smallstep',
        agent: 'step',
        forcePaste: true
      })
    ).resolves.toBe(false)

    mocks.inspectRuntimeTerminalProcess.mockRejectedValueOnce(new Error('inspection unavailable'))
    await expect(
      pasteDraftToAgentPtyWhenReady({
        ptyId: 'pty-local-1',
        content: 'do not paste without inspector',
        agent: 'step',
        forcePaste: true
      })
    ).resolves.toBe(false)
    expect(mocks.sendRuntimePtyInputVerified).not.toHaveBeenCalled()

    mocks.inspectRuntimeTerminalProcess.mockResolvedValueOnce({
      foregroundProcess: 'step',
      verifiedForegroundAgent: 'step',
      hasChildProcesses: true
    })
    await expect(
      pasteDraftToAgentPtyWhenReady({
        ptyId: 'pty-local-1',
        content: 'do not paste without verified process key',
        agent: 'step',
        forcePaste: true
      })
    ).resolves.toBe(false)

    mocks.inspectRuntimeTerminalProcess.mockResolvedValueOnce({
      foregroundProcess: 'step',
      verifiedForegroundAgent: 'step',
      verifiedForegroundProcessKey: 'step-a',
      hasChildProcesses: true
    })
    await expect(
      pasteDraftToAgentPtyWhenReady({
        ptyId: 'pty-local-1',
        content: 'verified step draft',
        agent: 'step',
        forcePaste: true
      })
    ).resolves.toBe(true)
    expect(mocks.sendRuntimePtyInputVerified.mock.calls.map((call) => call[1])).toEqual([
      '\x1b[200~echo run-me\x1b[201~'
    ])
  })

  it('keeps one verified Step process through draft paste and delayed Enter', async () => {
    vi.useFakeTimers()
    mocks.evaluateDraftHook.mockResolvedValue({
      allowed: true,
      text: 'echo run-me',
      enter: true
    })
    mocks.inspectRuntimeTerminalProcess.mockResolvedValue(stepInspection('step-a'))

    const pending = pasteDraftToAgentPtyWhenReady({
      ptyId: 'pty-local-1',
      content: 'submit only into Step',
      agent: 'step',
      submit: true,
      forcePaste: true
    })

    await vi.runAllTimersAsync()
    await expect(pending).resolves.toBe(true)
    expect(writtenBytes()).toEqual(['\x1b[200~echo run-me\x1b[201~', '\r'])
  })

  it('withholds delayed Step Enter when Smallstep replaces Step after the draft paste', async () => {
    vi.useFakeTimers()
    mocks.inspectRuntimeTerminalProcess
      .mockResolvedValueOnce({
        foregroundProcess: 'step',
        verifiedForegroundAgent: 'step',
        verifiedForegroundProcessKey: 'step-a',
        hasChildProcesses: true
      })
      .mockResolvedValueOnce({
        foregroundProcess: 'step',
        verifiedForegroundAgent: null,
        hasChildProcesses: true
      })

    const pending = pasteDraftToAgentPtyWhenReady({
      ptyId: 'pty-local-1',
      content: 'submit only into Step',
      agent: 'step',
      submit: true,
      forcePaste: true
    })

    await vi.runAllTimersAsync()
    await expect(pending).resolves.toBe(false)
    expect(mocks.sendRuntimePtyInputVerified.mock.calls.map((call) => call[1])).toEqual([
      '\x1b[200~echo run-me\x1b[201~'
    ])
  })

  it('withholds delayed Step Enter when another verified Step replaces it in the same PTY', async () => {
    vi.useFakeTimers()
    mocks.inspectRuntimeTerminalProcess
      .mockResolvedValueOnce(stepInspection('step-a'))
      .mockResolvedValueOnce(stepInspection('step-b'))

    const pending = pasteDraftToAgentPtyWhenReady({
      ptyId: 'pty-local-1',
      content: 'submit only into Step A',
      agent: 'step',
      submit: true,
      forcePaste: true
    })

    await vi.runAllTimersAsync()
    await expect(pending).resolves.toBe(false)
    expect(writtenBytes()).toEqual(['\x1b[200~echo run-me\x1b[201~'])
  })

  it('rechecks Step ownership after a deferred write acquires the PTY lock', async () => {
    const ptyId = 'pty-deferred-1'
    mocks.evaluateDraftHook.mockResolvedValue({
      allowed: true,
      text: 'echo run-me',
      enter: false
    })
    let ownsStep = true
    mocks.inspectRuntimeTerminalProcess.mockImplementation(async () => ({
      foregroundProcess: 'step',
      verifiedForegroundAgent: ownsStep ? 'step' : null,
      verifiedForegroundProcessKey: ownsStep ? 'step-a' : null,
      hasChildProcesses: true
    }))
    let releaseBlocker!: () => void
    const blocker = runTerminalPtyInputTransaction(
      ptyId,
      () =>
        new Promise<void>((resolve) => {
          releaseBlocker = resolve
        })
    )
    const pending = pasteDraftToAgentPtyWhenReady({
      ptyId,
      content: 'do not paste into returned shell',
      agent: 'step',
      forcePaste: true
    })
    for (let i = 0; i < 10; i += 1) {
      await Promise.resolve()
    }
    ownsStep = false
    releaseBlocker()
    await blocker

    await expect(pending).resolves.toBe(false)
    expect(mocks.inspectRuntimeTerminalProcess).toHaveBeenCalledTimes(1)
    expect(mocks.sendRuntimePtyInputVerified).not.toHaveBeenCalled()
  })

  it('refuses Step paste when another verified Step replaces the owner proven by fallback readiness', async () => {
    mocks.evaluateDraftHook.mockResolvedValue({
      allowed: true,
      text: 'echo run-me',
      enter: false
    })
    mocks.waitForAgentDraftInputReady.mockResolvedValueOnce(false)
    mocks.inspectRuntimeTerminalProcess
      .mockResolvedValueOnce(stepInspection('step-a'))
      .mockResolvedValueOnce(stepInspection('step-b'))

    await expect(
      pasteDraftToAgentPtyWhenReady({
        ptyId: 'pty-local-1',
        content: 'do not paste into replacement Step',
        agent: 'step',
        forcePaste: true
      })
    ).resolves.toBe(false)
    expect(writtenBytes()).toEqual([])
  })

  it('pins Step proven by hook foreground observation and rejects a replacement before paste', async () => {
    mocks.inspectRuntimeTerminalProcess
      .mockResolvedValueOnce(observedForeground('pty-local-1', 'non-shell', 'step', 'step-a'))
      .mockResolvedValueOnce(stepInspection('step-b'))

    await expect(
      pasteDraftToAgentPtyWhenReady({
        ptyId: 'pty-local-1',
        content: 'do not paste into replacement Step',
        agent: 'step',
        forcePaste: true
      })
    ).resolves.toBe(false)
    expect(writtenBytes()).toEqual([])
  })

  it('reports a Step follow-up as unsent when the hook keeps it as a draft', async () => {
    mocks.evaluateDraftHook.mockResolvedValue({ allowed: true, text: 'review first', enter: false })
    mocks.inspectRuntimeTerminalProcess.mockResolvedValue(stepInspection('step-a'))
    const submitted = await sendFollowupPromptWhenAgentReady({
      ptyId: 'pty-local-1',
      agent: 'step',
      prompt: 'review first'
    })
    expect(submitted).toBe(false)
    expect(writtenBytes()).toEqual(['\x1b[200~review first\x1b[201~'])
  })

  it('keeps the first verified Step pinned across follow-up readiness and delayed Enter', async () => {
    vi.useFakeTimers()
    mocks.evaluateDraftHook.mockResolvedValue({
      allowed: true,
      text: 'echo run-me',
      enter: true
    })
    mocks.inspectRuntimeTerminalProcess.mockResolvedValue(stepInspection('step-a'))

    const pending = sendFollowupPromptWhenAgentReady({
      ptyId: 'pty-local-1',
      agent: 'step',
      prompt: 'hello verified step'
    })

    await vi.runAllTimersAsync()
    await expect(pending).resolves.toBe(true)
    expect(writtenBytes()).toEqual(['\x1b[200~echo run-me\x1b[201~', '\r'])
  })

  it('does not let a replacement verified Step take over follow-up paste after readiness saw the first', async () => {
    mocks.inspectRuntimeTerminalProcess
      .mockResolvedValueOnce(stepInspection('step-a'))
      .mockResolvedValueOnce(stepInspection('step-b'))

    await expect(
      sendFollowupPromptWhenAgentReady({
        ptyId: 'pty-local-1',
        agent: 'step',
        prompt: 'hello verified step'
      })
    ).resolves.toBe(false)
    expect(writtenBytes()).toEqual([])
  })

  it('reports a follow-up unconfirmed when Step is replaced after its paste but before Enter', async () => {
    vi.useFakeTimers()
    mocks.evaluateDraftHook.mockResolvedValue({
      allowed: true,
      text: 'echo run-me',
      enter: true
    })
    mocks.inspectRuntimeTerminalProcess
      .mockResolvedValueOnce(stepInspection('step-a'))
      .mockResolvedValueOnce(stepInspection('step-a'))
      .mockResolvedValue(stepInspection('step-b'))

    const pending = sendFollowupPromptWhenAgentReady({
      ptyId: 'pty-local-1',
      agent: 'step',
      prompt: 'hello verified step'
    })

    await vi.runAllTimersAsync()
    await expect(pending).resolves.toBe(false)
    expect(writtenBytes()).toEqual(['\x1b[200~echo run-me\x1b[201~'])
  })

  it('fails closed before writing Step paste during a held or detached handoff', async () => {
    mocks.evaluateDraftHook.mockResolvedValue({
      allowed: true,
      text: 'do not queue',
      enter: false
    })
    mocks.inspectRuntimeTerminalProcess.mockResolvedValue(stepInspection('step-a'))
    const ptyId = 'pty-handoff-1'
    beginOwnershipReleaseHold('t-hold', [ptyId])
    try {
      await expect(
        pasteDraftToAgentPtyWhenReady({
          ptyId,
          content: 'do not queue',
          agent: 'step',
          forcePaste: true
        })
      ).resolves.toBe(false)
    } finally {
      clearOwnershipReleaseHoldForPty(ptyId)
    }
    markPtyDetachedFromWindow(ptyId)
    try {
      await expect(
        pasteDraftToAgentPtyWhenReady({
          ptyId,
          content: 'do not queue',
          agent: 'step',
          forcePaste: true
        })
      ).resolves.toBe(false)
    } finally {
      clearPtyDetachedFromWindow(ptyId)
    }
    expect(writtenBytes()).toEqual([])
  })

  it('withholds delayed Step Enter while a window handoff holds the PTY', async () => {
    vi.useFakeTimers()
    const ptyId = 'pty-enter-hold-1'
    mocks.evaluateDraftHook.mockResolvedValue({
      allowed: true,
      text: 'echo run-me',
      enter: true
    })
    mocks.inspectRuntimeTerminalProcess.mockResolvedValue(stepInspection('step-a'))
    mocks.sendRuntimePtyInputVerified.mockImplementation(async (_ptyId, data) => {
      if (data === '\x1b[200~echo run-me\x1b[201~') {
        beginOwnershipReleaseHold('t-enter', [ptyId])
      }
      return true
    })
    try {
      const pending = pasteDraftToAgentPtyWhenReady({
        ptyId,
        content: 'submit only into Step',
        agent: 'step',
        submit: true,
        forcePaste: true
      })
      await vi.runAllTimersAsync()
      await expect(pending).resolves.toBe(false)
      expect(writtenBytes()).toEqual(['\x1b[200~echo run-me\x1b[201~'])
    } finally {
      clearOwnershipReleaseHoldForPty(ptyId)
    }
  })

  it('does not write a bracketed-paste closer to a replacement Step after chunk ownership fails', async () => {
    const text = 'x'.repeat(70 * 1024)
    mocks.evaluateDraftHook.mockResolvedValue({ allowed: true, text, enter: false })
    mocks.inspectRuntimeTerminalProcess
      .mockResolvedValueOnce(stepInspection('step-a'))
      // Every later fresh proof still sees the replacement, including the closer's guard.
      .mockResolvedValue(stepInspection('step-b'))

    await expect(
      pasteDraftToAgentPtyWhenReady({
        ptyId: 'pty-chunk-1',
        content: text,
        agent: 'step',
        forcePaste: true
      })
    ).resolves.toBe(false)
    expect(writtenBytes()).toEqual(['\x1b[200~'])
  })

  it('closes an open bracketed paste when transient Step proof loss recovers', async () => {
    const text = 'x'.repeat(70 * 1024)
    mocks.evaluateDraftHook.mockResolvedValue({ allowed: true, text, enter: false })
    mocks.inspectRuntimeTerminalProcess
      .mockResolvedValueOnce(stepInspection('step-a'))
      .mockResolvedValueOnce({
        foregroundProcess: 'step',
        verifiedForegroundAgent: null,
        hasChildProcesses: true
      })
      .mockResolvedValue(stepInspection('step-a'))

    await expect(
      pasteDraftToAgentPtyWhenReady({
        ptyId: 'pty-chunk-transient',
        content: text,
        agent: 'step',
        forcePaste: true
      })
    ).resolves.toBe(false)
    expect(writtenBytes()).toEqual(['\x1b[200~', '\x1b[201~'])
  })
})

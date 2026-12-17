import { rm } from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_PROMPT_SUBMIT,
  buildAgentPromptPasteBytes
} from '../../../../shared/agent-launch/startup/agent-prompt-injection'
import { disposePtyIpc, installPtyIpc } from '../../../ipc/pty/register-handlers'
import { createFakeProvider } from '../../../ipc/pty/delivery/pty-window-holder-test-harness'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../../ipc/pty/provider/registry'
import { OrcaRuntimeService } from '../../orca-runtime'
import type { AgentPromptActivity } from './agent-prompt-submission-verification'
import type { RuntimeAgentPromptWriteOptions } from './agent-prompt-write-options'

const PTY_ID = 'pty_resubmit'
const HANDLE = 'term_resubmit'
const PROMPT =
  'You are a worker started by Orca, the multi-agent IDE you are running in. Get your task from Orca by running `orca orchestration brief --dispatch ctx_7a1e3c9b4d2f`, then follow it.'

class ResubmitTestRuntime extends OrcaRuntimeService {
  draftReads: (string | undefined)[] = []
  renderGateCalls: { pasteIngestMs: number; prompt: string | undefined }[] = []
  hostPlatform: NodeJS.Platform = 'win32'

  protected override getPtyWriteHostPlatform(): NodeJS.Platform {
    return this.hostPlatform
  }

  protected override async readCurrentTerminalWaitScreen() {
    const draft = this.draftReads.shift()
    return { lines: [], waitText: '', draft, isAlternateScreen: false, sequence: 0, generation: 1 }
  }

  protected override createAgentPromptRenderGate(
    _ptyId: string,
    pasteIngestMs: number,
    prompt?: string
  ) {
    this.renderGateCalls.push({ pasteIngestMs, prompt })
    return {
      arm: () => undefined,
      wait: async () => 'draft' as const,
      dispose: () => undefined
    }
  }

  setupAgentPty(agent: 'codex' | 'omp' | 'antigravity'): void {
    this.registerPty(PTY_ID, 'repo_1::C:\\Users\\alice\\repo', null, {
      tabId: 'tab_1',
      leafId: '11111111-1111-4111-8111-111111111111',
      terminalHandle: HANDLE,
      launchedAgent: agent,
      freshSpawn: true
    })
    const pty = this.ptysById.get(PTY_ID)
    if (pty) {
      pty.launchAgent = agent
      pty.foregroundAgent = agent
    }
  }

  get controller() {
    return this.ptyController!
  }

  async paintDialog(): Promise<void> {
    this.onPtyData(
      PTY_ID,
      '\x1b[2J\x1b[HCodex found new hooks in this project.\r\n› 1. Trust and run them\r\n  2. Skip\r\nPress enter to continue\r\n',
      Date.now()
    )
    await this.headlessTerminals.get(PTY_ID)?.writeChain
  }

  runResubmit(
    generation: number,
    options: RuntimeAgentPromptWriteOptions,
    held: {
      baseline: AgentPromptActivity
      readActivity: () => AgentPromptActivity
      prompt: string
      heldBudgetMs: number
    }
  ): Promise<number> {
    return this.resubmitHeldAgentPromptForSend(PTY_ID, generation, options, held)
  }

  runWriteTerminalAgentPrompt(
    generation: number,
    pastePayload: string,
    options: RuntimeAgentPromptWriteOptions
  ) {
    return this.writeTerminalAgentPrompt(HANDLE, PTY_ID, generation, pastePayload, options)
  }
}

describe('resubmitHeldAgentPrompt single-miss resilience and renderGate ordering', () => {
  const stagedFiles: string[] = []

  afterEach(async () => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    while (stagedFiles.length > 0) {
      const file = stagedFiles.pop()
      if (file) {
        await rm(file, { force: true }).catch(() => undefined)
      }
    }
  })

  it('requires two consecutive gone reads after a gated retry so one repaint miss does not exit early', async () => {
    vi.useFakeTimers()
    const runtime = new ResubmitTestRuntime(null)
    const writes: string[] = []
    runtime.setPtyController({
      write: (_ptyId, data) => {
        writes.push(data)
        return true
      },
      kill: vi.fn(),
      getForegroundProcess: async () => null
    })
    runtime.setupAgentPty('codex')

    // Sequence of readHeldPromptDraft reads:
    // Retry 1: holds (main check) -> holds (post-beforeWrite recheck) => writes Enter #1 (gatedResubmits = 1)
    // Check 2: undefined (single transient repaint miss!) => must NOT exit (consecutiveGoneReads = 1)
    // Check 3: holds (main check) -> holds (post-beforeWrite recheck) => resets counter, writes Enter #2 (gatedResubmits = 2)
    // Check 4: undefined (miss #1) -> Check 5: undefined (miss #2) => exits cleanly with resubmits = 2!
    runtime.draftReads = [PROMPT, PROMPT, undefined, PROMPT, PROMPT, undefined, undefined]

    const baseline: AgentPromptActivity = {
      generation: 1,
      permissionSequence: 0,
      workingSequence: 0,
      explicitWorkingStartedAt: null,
      outputSequence: 0,
      status: 'idle'
    }
    const resubmitPromise = runtime.runResubmit(
      1,
      { inputKind: 'orchestration' },
      {
        baseline,
        readActivity: () => baseline,
        prompt: PROMPT,
        heldBudgetMs: 12_000
      }
    )

    await vi.advanceTimersByTimeAsync(15_000)
    const resubmits = await resubmitPromise

    expect(resubmits).toBe(2)
    expect(writes).toEqual([AGENT_PROMPT_SUBMIT, AGENT_PROMPT_SUBMIT])
    expect(runtime.draftReads).toHaveLength(0)
  })

  it('creates renderGate after Windows Antigravity prompt-file offload using the rewritten short pointer', async () => {
    const runtime = new ResubmitTestRuntime(null)
    const written: string[] = []
    runtime.setPtyController({
      write: (_ptyId, data) => {
        written.push(data)
        return true
      },
      kill: vi.fn(),
      getForegroundProcess: async () => null
    })
    runtime.setupAgentPty('antigravity')

    const largeDesktopPrompt = 'A'.repeat(4_500)
    const rawPaste = buildAgentPromptPasteBytes(largeDesktopPrompt)

    await runtime.runWriteTerminalAgentPrompt(1, rawPaste, {
      inputKind: 'driving',
      promptForSchedule: largeDesktopPrompt,
      acceptQueued: true,
      requestId: 'req_agy_offload',
      observationTimeoutMs: 0
    })

    // Track the staged prompt file for cleanup.
    const pathMatch = written[0]?.match(/"([^"]+prompt-[^"]+\.md)"/)
    if (pathMatch?.[1]) {
      stagedFiles.push(pathMatch[1])
    }

    expect(runtime.renderGateCalls).toHaveLength(1)
    // renderGate must see the rewritten short pointer, not the original 4,500-char prompt.
    expect(runtime.renderGateCalls[0].prompt).not.toBe(largeDesktopPrompt)
    expect(runtime.renderGateCalls[0].prompt?.length).toBeLessThan(300)
    expect(runtime.renderGateCalls[0].pasteIngestMs).toBeLessThan(20)
  })
})

class EmptyComposerRuntime extends ResubmitTestRuntime {
  protected override classifyAntigravityComposerBeforeSubmit() {
    return 'empty' as const
  }
}

it.each(
  ['dialog', 'typing', 'stop', 'abort'].flatMap((change) =>
    ['Enter', 'OMP', 'paste', 'repaste'].map((frame) => ({ change, frame }))
  )
)('rechecks a queued $frame after $change', async ({ change, frame }) => {
  const repaste = frame === 'repaste'
  const afterPaste = frame === 'Enter' || repaste
  const runtime = repaste ? new EmptyComposerRuntime(null) : new ResubmitTestRuntime(null)
  const previous = getLocalPtyProvider()
  const { provider, writes } = createFakeProvider()
  const queued = Promise.withResolvers<void>()
  const blocker = Promise.withResolvers<boolean>()
  const controller = new AbortController()
  setLocalPtyProvider(provider)
  const { inputQueue } = installPtyIpc({ runtime })
  const write = runtime.controller.write
  runtime.controller.write = (...args) => {
    if (!afterPaste || writes.length === 1) {
      void inputQueue.run(
        PTY_ID,
        () => blocker.promise,
        () => false
      )
      queued.resolve()
    }
    return write(...args)
  }
  runtime.setupAgentPty(repaste ? 'antigravity' : frame === 'OMP' ? 'omp' : 'codex')
  try {
    if (repaste) {
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    }
    const send = runtime.runWriteTerminalAgentPrompt(1, buildAgentPromptPasteBytes('brief'), {
      promptForSchedule: 'brief',
      inputKind: 'orchestration',
      acceptQueued: true,
      withholdSubmitOnDialog: true,
      requestId: 'queued',
      signal: controller.signal,
      observationTimeoutMs: 0
    })
    if (repaste) {
      await vi.advanceTimersByTimeAsync(1600)
      vi.useRealTimers()
    }
    await Promise.race([queued.promise, send])
    if (change === 'dialog') {
      await runtime.paintDialog()
    } else if (change === 'typing') {
      runtime.terminalRunFacts.recordInput(PTY_ID, 'driving', 'x')
    } else if (change === 'stop') {
      runtime.markPtyStopRequested(PTY_ID)
    } else {
      controller.abort()
    }
    blocker.resolve(true)
    if (change === 'stop' || change === 'abort') {
      await expect(send).rejects.toThrow(
        change === 'stop' ? 'terminal_not_writable' : 'request_aborted'
      )
    } else if (!afterPaste) {
      await expect(send).rejects.toThrow('agent_prompt_blocked')
    } else {
      expect(await send).toMatchObject({
        submits: 0,
        prompt: {
          submit: {
            withheldFor: change === 'dialog' ? 'agent-interactive-prompt' : 'terminal-input'
          }
        }
      })
    }
    expect(writes.map((write) => write.data)).toEqual(
      afterPaste ? [buildAgentPromptPasteBytes('brief')] : []
    )
  } finally {
    vi.useRealTimers()
    blocker.resolve(false)
    disposePtyIpc()
    setLocalPtyProvider(previous)
    runtime.onPtyExit(PTY_ID, 0)
  }
})

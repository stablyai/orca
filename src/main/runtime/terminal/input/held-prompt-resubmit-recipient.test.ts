import { afterEach, expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import type { AgentPromptWaitTextCache } from './agent-prompt-submission-verification'

const COMPOSER = '\x1b[?2004h\x1b[?1049h› Ask Codex to do anything\r\n'
const TAB = 'tab_worker'
const LEAF = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

/** The real runtime, with the seams a spawned PTY goes through and one hook into its activity read. */
class HeldPromptRuntime extends OrcaRuntimeService {
  /** Runs once, right after the next read of the agent's activity. */
  afterNextActivityRead: (() => void) | null = null

  incarnationOf(ptyId: string): string | null | undefined {
    return this.ptysById.get(ptyId)?.incarnationId
  }

  handleFor(ptyId: string): string {
    const pty = this.ptysById.get(ptyId)
    if (!pty) {
      throw new Error(`no PTY ${ptyId}`)
    }
    return this.issuePtyHandle(pty)
  }

  protected override getAgentPromptActivity(
    handle: string,
    ptyId: string,
    waitTextCache?: AgentPromptWaitTextCache
  ): ReturnType<OrcaRuntimeService['getAgentPromptActivity']> {
    const activity = super.getAgentPromptActivity(handle, ptyId, waitTextCache)
    const hook = this.afterNextActivityRead
    this.afterNextActivityRead = null
    hook?.()
    return activity
  }
}

let runtime: HeldPromptRuntime | undefined

afterEach(async () => {
  await runtime?.onPtyExit('pty-1', 0)
  runtime = undefined
})

/**
 * The runtime's own writer, end to end: a sent prompt's held-prompt retry presses Enter again after
 * awaited reads, and must not reach a process that replaced the bound one while it waited, nor go
 * in once the caller's own check (a worker's Dispatch stopped) refuses. Only the PTY controller is
 * a stand-in, recording each write and the incarnation it reached.
 */
it.each(['replaced', 'stopped'] as const)(
  'sends no held-prompt Enter once the bound process is %s during its last wait',
  async (change) => {
    const rt = new HeldPromptRuntime()
    runtime = rt
    const writes: { data: string; to: string | null | undefined }[] = []
    rt.setPtyController({
      write: (ptyId: string, data: string) => {
        writes.push({ data, to: rt.incarnationOf(ptyId) })
        return true
      },
      kill: () => true,
      getForegroundProcess: async () => 'codex',
      getSize: () => ({ cols: 100, rows: 30 })
    })
    // A codex this runtime launched, whose prompt sends retry Enter while the composer may hold it.
    rt.registerPty('pty-1', 'wt-1', null, {
      tabId: TAB,
      leafId: LEAF,
      incarnationId: 'inc-1',
      agentLaunchAuthority: { launchToken: 'launch-token', launchAgent: 'codex' }
    })
    rt.onPtyData('pty-1', COMPOSER, 1)
    const handle = rt.handleFor('pty-1')
    const bound = rt.getTerminalPromptRequestBinding(handle)

    // The send's third write check is the held-prompt retry's; the change lands right after it,
    // during the retry's last awaited read before its Enter.
    let checks = 0
    let accepted = 0
    let stopped = false
    const changeNow = (): void => {
      if (change === 'stopped') {
        stopped = true
        return
      }
      rt.registerPty('pty-1', 'wt-1', null, { tabId: TAB, leafId: LEAF, incarnationId: 'inc-2' })
    }

    // The send's own receipt, read once its writes end, may refuse for a replaced process; this
    // test is about what those writes reached.
    await rt
      .sendTerminalAgentPrompt(handle, 'Carry out the task.', {
        inputKind: 'orchestration',
        acceptQueued: true,
        observationTimeoutMs: 0,
        requestId: 'req-1',
        composerReady: true,
        expectedBinding: { ptyId: bound.ptyId, processIncarnation: bound.processIncarnation },
        beforeWrite: () => {
          checks += 1
          if (checks === 3) {
            rt.afterNextActivityRead = changeNow
          }
        },
        assertBeforeWrite: () => {
          if (stopped) {
            throw new Error('request_aborted')
          }
        },
        onWritten: () => {
          accepted += 1
        }
      })
      .catch(() => undefined)

    // The retry's check ran, so it was about to press Enter when the change landed.
    expect(checks).toBe(3)
    // The paste and first Enter reached the bound process; no further Enter went in anywhere.
    expect(writes).toEqual([
      { data: expect.stringContaining('Carry out the task.'), to: 'inc-1' },
      { data: '\r', to: 'inc-1' }
    ])
    // The writer reports exactly the writes the PTY took: the paste and the first Enter.
    expect(accepted).toBe(2)
  },
  20_000
)

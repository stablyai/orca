import { afterEach, expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import type { AgentPromptWaitTextCache } from './agent-prompt-submission-verification'

const COMPOSER = '\x1b[?2004h\x1b[?1049h› Ask Codex to do anything\r\n'
const TAB = 'tab_worker'
const LEAF = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'

class HeldPromptRuntime extends OrcaRuntimeService {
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

it('sends no held-prompt resubmit Enter once the bound process is replaced during its last wait (C3-1)', async () => {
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
  rt.registerPty('pty-1', 'wt-1', null, {
    tabId: TAB,
    leafId: LEAF,
    incarnationId: 'inc-1',
    agentLaunchAuthority: { launchToken: 'launch-token', launchAgent: 'codex' }
  })
  rt.onPtyData('pty-1', COMPOSER, 1)
  const handle = rt.handleFor('pty-1')
  const bound = rt.getTerminalPromptRequestBinding(handle)

  // The third beforeWrite is the held-prompt resubmit's; replace the process right after its last awaited read.
  let checks = 0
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
          rt.afterNextActivityRead = () => {
            rt.registerPty('pty-1', 'wt-1', null, {
              tabId: TAB,
              leafId: LEAF,
              incarnationId: 'inc-2'
            })
          }
        }
      }
    })
    .catch(() => undefined)

  expect(checks).toBe(3)
  expect(writes).toEqual([
    { data: expect.stringContaining('Carry out the task.'), to: 'inc-1' },
    { data: '\r', to: 'inc-1' }
  ])
}, 20_000)

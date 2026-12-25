import { OrcaRuntimeService } from '../../orca-runtime'
import { AGENT_PROMPT_BRACKETED_PASTE_END } from '../../../../shared/agent-launch/startup/agent-prompt-injection'
import type { RuntimeAgentPromptWriteOptions } from './agent-prompt-write-options'

type HeldPromptPaneOptions = {
  agent: 'pi' | 'omp' | 'cursor' | 'claude' | 'opencode' | 'dsh' | 'kimi'
  /** The screen the agent shows before the send. */
  idleScreen: string
  /** The screen the agent paints once a paste lands, whether or not Enter came with it; absent when it has yet to read the paste. */
  afterPaste?: string
  /** The agent's reaction to each bare Enter, by its 1-based count: the screen it paints, if any. */
  onEnter?: (bareEnters: number) => string | undefined
}

/** A live agent pane whose PTY answers the send's paste and bare Enters with scripted screens. */
export async function startHeldPromptPane(options: HeldPromptPaneOptions) {
  const runtime = new OrcaRuntimeService()
  const ptyId = `pty-${options.agent}`
  const writes: string[] = []
  let now = 10_000
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: matches runtime PTY test harness internals.
  const internals = runtime as unknown as {
    registerPty: (ptyId: string, worktreeId: string) => void
    issuePtyHandle: (pty: unknown) => void
    ptysById: Map<string, { launchAgent?: string; incarnationId?: string | null }>
    handles: Map<string, unknown>
    headlessTerminals: Map<string, { writeChain: Promise<void> }>
  }
  const feed = (chunk: string): void => {
    runtime.onPtyData(ptyId, chunk, ++now)
  }
  const bareEnters = (): number => writes.filter((chunk) => chunk === '\r').length
  runtime.setPtyController({
    write: (_ptyId: string, data: string) => {
      writes.push(data)
      const screen = data.includes(AGENT_PROMPT_BRACKETED_PASTE_END)
        ? options.afterPaste
        : data === '\r'
          ? options.onEnter?.(bareEnters())
          : undefined
      if (screen !== undefined) {
        // A PTY answers a write only in a later event-loop turn, never inside it.
        setImmediate(feed, screen)
      }
      return true
    },
    kill: () => true,
    getForegroundProcess: async () => options.agent,
    getSize: () => ({ cols: 100, rows: 30 })
  })
  internals.registerPty(ptyId, `wt-${options.agent}`)
  const pty = internals.ptysById.get(ptyId)!
  pty.launchAgent = options.agent
  pty.incarnationId = 'inc-1'
  internals.issuePtyHandle(pty)
  const [handle] = internals.handles.keys()
  const paint = async (screen: string): Promise<void> => {
    feed(screen)
    await internals.headlessTerminals.get(ptyId)!.writeChain
  }
  await paint(options.idleScreen)
  return {
    runtime,
    handle,
    writes,
    bareEnters,
    /** Paints a screen and waits until the runtime has read it. */
    paint,
    send: (prompt: string, sendOptions: RuntimeAgentPromptWriteOptions) =>
      runtime.sendTerminalAgentPrompt(handle, prompt, {
        acceptQueued: true,
        observationTimeoutMs: 0,
        requestId: `req-${options.agent}-retry`,
        ...sendOptions
      }),
    exit: () => runtime.onPtyExit(ptyId, 0)
  }
}

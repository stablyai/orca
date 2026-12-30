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
  const { records, screens } = runtime.parts
  const feed = (chunk: string): void => {
    runtime.parts.ingestion.onPtyData(ptyId, chunk, ++now)
  }
  const bareEnters = (): number => writes.filter((chunk) => chunk === '\r').length
  runtime.parts.ptyHost.setPtyController({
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
  runtime.parts.registry.registerPty(ptyId, `wt-${options.agent}`)
  const pty = records.ptysById.get(ptyId)!
  pty.launchAgent = options.agent
  records.terminalIdentity.setPtyIncarnationId(pty, 'inc-1')
  records.issuePtyHandle(pty)
  const [handle] = records.handles.keys()
  const paint = async (screen: string): Promise<void> => {
    feed(screen)
    await screens.headlessTerminals.get(ptyId)!.writeChain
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
      runtime.parts.input.sendTerminalAgentPrompt(handle, prompt, {
        acceptQueued: true,
        observationTimeoutMs: 0,
        requestId: `req-${options.agent}-retry`,
        ...sendOptions
      }),
    exit: () => runtime.parts.exits.onPtyExit(ptyId, 0)
  }
}

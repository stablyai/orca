import type { TerminalInputPart } from '../../../../../../terminal/input/terminal-input-part'
import type { TerminalOutputPart } from '../../../../../../terminal/output/terminal-output-part'

/** Whether the pane still shows a screen only a person can answer: one tail read, no waiter kept. */
export async function stillBlocked(
  input: Pick<TerminalInputPart, 'waitForTerminal'>,
  terminalHandle: string
): Promise<boolean> {
  const probe = await input
    .waitForTerminal(terminalHandle, { condition: 'tui-idle', launchReadiness: true, timeoutMs: 1 })
    .catch(() => null)
  return probe?.satisfied === false && probe.blockedReason !== undefined
}

/** Resolves on the pane's next output, its exit or an abort, whichever is first. */
export function nextOutput(
  runtime: {
    parts: {
      input: Pick<TerminalInputPart, 'waitForTerminal'>
      output: Pick<TerminalOutputPart, 'subscribeToTerminalData'>
    }
  },
  handle: string,
  ptyId: string | null,
  signal: AbortSignal
): Promise<void> {
  const stop = new AbortController()
  return new Promise<void>((resolve) => {
    if (signal.aborted) {
      resolve()
      return
    }
    const unsubscribe = ptyId
      ? runtime.parts.output.subscribeToTerminalData(ptyId, () => resolve())
      : () => {}
    signal.addEventListener('abort', () => resolve(), { once: true, signal: stop.signal })
    runtime.parts.input.waitForTerminal(handle, { condition: 'exit', signal: stop.signal }).then(
      () => resolve(),
      () => resolve()
    )
    stop.signal.addEventListener('abort', () => unsubscribe())
  }).finally(() => stop.abort())
}

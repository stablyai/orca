import {
  AGENT_PROMPT_SUBMIT,
  getAgentPromptSubmitDelayMs,
  getWindowsInputRecordPasteBurstMs,
  resolveAgentPromptSubmitDelayForAgent
} from '#shared/agent-launch/startup/agent-prompt-injection'
import type { TerminalAgent } from '#shared/agent-status/identity/terminal-agent'
import { iterateTerminalInputChunks } from '#shared/terminal/input/terminal-input'
import { TerminalInputPreparationError, type TerminalInputSource } from './terminal-input-admission'
import type { TerminalInputKind } from '#shared/terminal/input/terminal-input-kind'
import {
  WRITE_ACCEPTED,
  writeRefused,
  writeUnverifiable,
  type WriteSettlement
} from '#shared/terminal/pty/lifecycle/pty-write-settlement'

export type RuntimeTerminalWriteOptions = {
  inputSource?: TerminalInputSource
  inputKind: TerminalInputKind
  /** Exempts Orca-internal writes whose exact bytes must not be rewritten by plugin hooks. */
  bypassPluginHooks?: true
  signal?: AbortSignal
  /** performance.now() at arrival; bounds a queued frame's endpoint re-attach wait. */
  arrivedAt?: number
  beforeWrite?: (ptyId: string, data?: string) => void | Promise<void>
  reserveWrite?: (ptyId: string) => void
  /** `data` is what the provider just took, so a caller can count the bytes that went out. */
  afterWrite?: (ptyId: string, data: string) => void | Promise<void>
  suffixFailureError?: string
  requireWriteSettlement?: true
  /** Hold an Enter until a fresh launch's composer is up, refusing the send if it never comes (#34580). */
  waitForLaunchComposer?: true
  /** A bare Enter here submits the text an earlier send left in the prompt; it is not a dialog's answer. */
  submitsPrompt?: true
  /** The bytes about to be sent as Enter, which can be more than one. */
  onEnterInput?: (input: string) => void
  /** The text to type once the interrupt went first: only then is the program that reads it in front. */
  prepareTextAfterInterrupt?: () => Promise<string | undefined>
  /** A cancelled request stops only the waits before typing: its client can ask for the result later. */
  finishOnceTyping?: true
  /** Cancels a send with `finishOnceTyping` until its first key. */
  signalBeforeTyping?: AbortSignal
}

export class RuntimeTerminalWriter {
  constructor(
    private readonly write: (ptyId: string, data: string, inputKind: TerminalInputKind) => boolean,
    private readonly getWriteHostPlatform: (ptyId: string) => NodeJS.Platform = () =>
      process.platform,
    private readonly getAgent: (ptyId: string) => TerminalAgent | null = () => null,
    private readonly writeWithSettlement?: (
      ptyId: string,
      data: string,
      inputKind: TerminalInputKind
    ) => WriteSettlement | Promise<WriteSettlement>,
    private readonly claimIdleShellPrompt: (ptyId: string) => Promise<boolean> = async () => false,
    private readonly readSubmitInput: (ptyId: string) => Promise<string> = async () =>
      AGENT_PROMPT_SUBMIT,
    private readonly foreground: {
      generationOf: (ptyId: string) => number
      provesNoAgent: (ptyId: string) => Promise<boolean>
    } = { generationOf: () => 0, provesNoAgent: async () => false }
  ) {}

  async writeAction(
    ptyId: string,
    action: { text?: string; enter?: boolean; interrupt?: boolean },
    payload: string,
    options: RuntimeTerminalWriteOptions
  ): Promise<WriteSettlement | undefined> {
    let acknowledgedPrefix = false
    const guardedOptions = options.requireWriteSettlement
      ? {
          ...options,
          afterWrite: async (id: string, data: string): Promise<void> => {
            acknowledgedPrefix = true
            await options.afterWrite?.(id, data)
          }
        }
      : options
    try {
      const settlement = await this.writeActionInOrder(ptyId, action, payload, guardedOptions)
      return acknowledgedPrefix && settlement?.outcome === 'refused'
        ? writeUnverifiable('partial_write', true)
        : settlement
    } catch (error) {
      if (acknowledgedPrefix) {
        return writeUnverifiable('partial_write', true)
      }
      if (options.requireWriteSettlement && error instanceof TerminalInputPreparationError) {
        return writeRefused('provider_refused_write')
      }
      throw error
    }
  }

  /** After the text, an interrupt would cancel that text instead of the program that is running. */
  private async writeActionInOrder(
    ptyId: string,
    action: { text?: string; enter?: boolean; interrupt?: boolean },
    payload: string,
    options: RuntimeTerminalWriteOptions
  ): Promise<WriteSettlement | undefined> {
    if (!action.interrupt || !(action.text || action.enter)) {
      return this.writeActionWithinLimit(ptyId, action, payload, options)
    }
    const generation = this.foreground.generationOf(ptyId)
    // The terminal can restart during a wait; the input was not meant for the new process.
    const assertCurrent = (signal = options.signal): void => {
      if (signal?.aborted) {
        throw new Error('request_aborted')
      }
      if (this.foreground.generationOf(ptyId) !== generation) {
        throw new Error('terminal_handle_stale')
      }
    }
    // An idle agent such as Codex quits on Ctrl+C and its shell would run the text, so an unproven
    // foreground keeps the interrupt last.
    const interruptsFirst = await this.foreground.provesNoAgent(ptyId)
    assertCurrent(options.signalBeforeTyping)
    if (!interruptsFirst) {
      return this.writeActionWithinLimit(ptyId, action, payload, options)
    }
    const settlement = await this.writeChunks(ptyId, '\x03', options)
    if (settlement && settlement.outcome !== 'accepted') {
      return settlement
    }
    await waitForTerminalWriteDelay(INTERRUPT_SETTLE_MS, options.signal)
    assertCurrent()
    const text = (await options.prepareTextAfterInterrupt?.()) ?? action.text
    assertCurrent()
    return this.writeActionWithinLimit(ptyId, { text, enter: action.enter }, payload, options)
  }

  private async writeActionWithinLimit(
    ptyId: string,
    action: { text?: string; enter?: boolean; interrupt?: boolean },
    payload: string,
    options: RuntimeTerminalWriteOptions
  ): Promise<WriteSettlement | undefined> {
    // RPC/mobile text may be paste-sized; chunk for PTY/ConPTY without merging the suffix.
    const text = typeof action.text === 'string' ? action.text : ''
    const hasSuffix = action.enter || action.interrupt
    if (text) {
      const settlement = await this.writeChunks(ptyId, text, options)
      if (settlement && settlement.outcome !== 'accepted') {
        return settlement
      }
    }
    if (hasSuffix) {
      const claimStartedAt = performance.now()
      // A shell at its prompt reads one line as typed; agent TUIs need the paste to settle.
      if (text && !(isSingleLine(text) && (await this.claimIdleShellPrompt(ptyId)))) {
        const platform = this.getWriteHostPlatform(ptyId)
        const agent = this.getAgent(ptyId)
        const ingestDelayMs = action.enter
          ? resolveAgentPromptSubmitDelayForAgent(platform, text, agent)
          : getAgentPromptSubmitDelayMs(platform, Buffer.byteLength(text, 'utf8'))
        // Enter must wait for host ingestion; a flat 500ms cannot cover 16MB.
        // Windows Codex also reads typed text one key event at a time and keeps a mid-burst Enter
        // as a newline, so add that burst, capped so the send still answers inside a phone's RPC timeout.
        const delayMs = Math.max(
          ingestDelayMs,
          Math.min(
            ingestDelayMs + getWindowsInputRecordPasteBurstMs(platform, agent, text),
            MAX_KEY_EVENT_BURST_SUBMIT_DELAY_MS
          )
        )
        // A failed idle proof already spent part of that wait, so a send is never slower than before.
        await waitForTerminalWriteDelay(
          Math.max(0, delayMs - (performance.now() - claimStartedAt)),
          options.signal
        )
      } else if (options.signal?.aborted) {
        // Match the settle path: a send cancelled during the idle proof must not submit.
        throw new Error('request_aborted')
      }
      // Read after the waits above, during which Claude can leave or open a dialog.
      const submitsPrompt = action.enter && (text || options.submitsPrompt)
      const enter = submitsPrompt ? await this.readSubmitInput(ptyId) : AGENT_PROMPT_SUBMIT
      if (submitsPrompt && options.signal?.aborted) {
        throw new Error('request_aborted')
      }
      const suffix = (action.enter ? enter : '') + (action.interrupt ? '\x03' : '')
      try {
        await options.beforeWrite?.(ptyId, suffix)
      } catch (error) {
        // The text already went out, so a caller that treats this as a refusal would type it twice.
        if (text) {
          return writeUnverifiable('partial_write', true)
        }
        if (options.suffixFailureError) {
          throw new Error(options.suffixFailureError)
        }
        throw error
      }
      options.reserveWrite?.(ptyId)
      if (action.enter) {
        options.onEnterInput?.(enter)
      }
      const settlement = await this.writeInput(ptyId, suffix, options)
      if (settlement && settlement.outcome !== 'accepted') {
        return settlement
      }
      await options.afterWrite?.(ptyId, suffix)
      return settlement
    }
    if (text) {
      return options.requireWriteSettlement ? WRITE_ACCEPTED : undefined
    }
    await options.beforeWrite?.(ptyId, payload)
    options.reserveWrite?.(ptyId)
    const settlement = await this.writeInput(ptyId, payload, options)
    if (settlement && settlement.outcome !== 'accepted') {
      return settlement
    }
    await options.afterWrite?.(ptyId, payload)
    return settlement
  }

  async writeChunks(
    ptyId: string,
    text: string,
    options: RuntimeTerminalWriteOptions
  ): Promise<WriteSettlement | undefined> {
    const chunks = iterateTerminalInputChunks(text)
    let chunk = chunks.next()
    while (!chunk.done) {
      await options.beforeWrite?.(ptyId, chunk.value)
      options.reserveWrite?.(ptyId)
      const settlement = await this.writeInput(ptyId, chunk.value, options)
      if (settlement && settlement.outcome !== 'accepted') {
        return settlement
      }
      await options.afterWrite?.(ptyId, chunk.value)
      chunk = chunks.next()
      if (!chunk.done) {
        await yieldBetweenTerminalInputChunks()
      }
    }
    return options.requireWriteSettlement ? WRITE_ACCEPTED : undefined
  }

  private async writeInput(
    ptyId: string,
    data: string,
    options: RuntimeTerminalWriteOptions
  ): Promise<WriteSettlement | undefined> {
    if (!options.requireWriteSettlement) {
      if (!this.write(ptyId, data, options.inputKind)) {
        throw new Error(options.suffixFailureError ?? 'terminal_not_writable')
      }
      return undefined
    }
    if (!this.writeWithSettlement) {
      return writeRefused('provider_cannot_settle')
    }
    try {
      return await this.writeWithSettlement(ptyId, data, options.inputKind)
    } catch {
      return writeUnverifiable('provider_threw_after_handoff', true)
    }
  }
}

// Why 20 s: a phone's terminal.send times out at 30 s and a lost reply is unknown delivery, so the
// held Enter leaves room for the launch-composer wait and relay latency.
const MAX_KEY_EVENT_BURST_SUBMIT_DELAY_MS = 20_000

// The interrupted program can still read keys while it ends, and would take the text.
const INTERRUPT_SETTLE_MS = 1_000

function isSingleLine(text: string): boolean {
  return !text.includes('\n') && !text.includes('\r')
}

function yieldBetweenTerminalInputChunks(): Promise<void> {
  return new Promise<void>((resolve) => setImmediate(resolve))
}

async function waitForTerminalWriteDelay(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (!signal) {
    await new Promise((resolve) => setTimeout(resolve, delayMs))
    return
  }
  if (signal.aborted) {
    throw new Error('request_aborted')
  }
  await new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new Error('request_aborted'))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, delayMs)
    signal.addEventListener('abort', onAbort, { once: true })
    if (signal.aborted) {
      onAbort()
    }
  })
}

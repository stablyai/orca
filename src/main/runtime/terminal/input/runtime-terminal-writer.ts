import type { RuntimePtyController } from '../lifecycle/runtime-pty-controller-contract'
import {
  getAgentPromptSubmitDelayMs,
  getWindowsInputRecordPasteBurstMs,
  resolveAgentPromptSubmitDelayForAgent
} from '../../../../shared/agent-launch/startup/agent-prompt-injection'
import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import { iterateTerminalInputChunks } from '../../../../shared/terminal/input/terminal-input'
import type { TerminalInputSource } from './terminal-input-admission'
import type { TerminalInputKind } from '../../../../shared/terminal/input/terminal-input-kind'
import {
  WRITE_ACCEPTED,
  writeRefused,
  writeUnverifiable,
  type WriteSettlement
} from '../../../../shared/terminal/pty/lifecycle/pty-write-settlement'

export type RuntimeTerminalWriteOptions = {
  inputSource?: TerminalInputSource
  inputKind: TerminalInputKind
  /** Exempts Orca-internal writes whose exact bytes must not be rewritten by plugin hooks. */
  bypassPluginHooks?: true
  signal?: AbortSignal
  /** performance.now() at arrival; bounds a queued frame's endpoint re-attach wait. */
  arrivedAt?: number
  beforeWrite?: (ptyId: string, data?: string) => void | Promise<void>
  canDispatch?: (ptyId: string) => boolean
  revalidateAfterWait?: (ptyId: string) => Promise<void>
  reserveWrite?: (ptyId: string) => void
  afterWrite?: (ptyId: string) => void | Promise<void>
  suffixFailureError?: string
  requireWriteSettlement?: true
  /** Hold an Enter until a fresh launch's composer is up, refusing the send if it never comes (#34580). */
  waitForLaunchComposer?: true
}

export class RuntimeTerminalWriter {
  constructor(
    private readonly write: RuntimePtyController['write'],
    private readonly getWriteHostPlatform: (ptyId: string) => NodeJS.Platform = () =>
      process.platform,
    private readonly getAgent: (ptyId: string) => TerminalAgent | null = () => null,
    private readonly writeWithSettlement?: RuntimePtyController['writeWithSettlement'],
    private readonly claimIdleShellPrompt: (ptyId: string) => Promise<boolean> = async () => false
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
          afterWrite: async (id: string): Promise<void> => {
            acknowledgedPrefix = true
            await options.afterWrite?.(id)
          }
        }
      : options
    try {
      const settlement = await this.writeActionWithinLimit(ptyId, action, payload, guardedOptions)
      return acknowledgedPrefix && settlement?.outcome === 'refused'
        ? writeUnverifiable('partial_write', true)
        : settlement
    } catch (error) {
      if (acknowledgedPrefix) {
        return writeUnverifiable('partial_write', true)
      }
      throw error
    }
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
      const suffix = (action.enter ? '\r' : '') + (action.interrupt ? '\x03' : '')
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
      try {
        await options.beforeWrite?.(ptyId, suffix)
      } catch (error) {
        if (options.suffixFailureError) {
          throw new Error(options.suffixFailureError)
        }
        throw error
      }
      options.reserveWrite?.(ptyId)
      const settlement = await this.writeInput(ptyId, suffix, options)
      if (settlement && settlement.outcome !== 'accepted') {
        return settlement
      }
      await options.afterWrite?.(ptyId)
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
    await options.afterWrite?.(ptyId)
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
      await options.afterWrite?.(ptyId)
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
    let denied: { error: unknown } | undefined
    const canDispatch = () => {
      try {
        return !options.signal?.aborted && (options.canDispatch?.(ptyId) ?? true)
      } catch (error) {
        denied = { error }
        return false
      }
    }
    const afterWait = options.revalidateAfterWait
      ? async () => {
          if (options.signal?.aborted) {
            return false
          }
          try {
            await options.revalidateAfterWait?.(ptyId)
            return true
          } catch (error) {
            denied = { error }
            return false
          }
        }
      : undefined
    if (!options.requireWriteSettlement) {
      const accepted = this.write(ptyId, data, options.inputKind, canDispatch, afterWait)
      if (!(typeof accepted === 'boolean' ? accepted : await accepted)) {
        if (denied) {
          throw denied.error
        }
        if (options.signal?.aborted) {
          throw new Error('request_aborted')
        }
        throw new Error(options.suffixFailureError ?? 'terminal_not_writable')
      }
      return undefined
    }
    if (!this.writeWithSettlement) {
      return writeRefused('provider_cannot_settle')
    }
    let settlement
    try {
      settlement = await this.writeWithSettlement(
        ptyId,
        data,
        options.inputKind,
        canDispatch,
        afterWait
      )
    } catch {
      return writeUnverifiable('provider_threw_after_handoff', true)
    }
    if (denied) {
      throw denied.error
    }
    return settlement
  }
}

// Why 20 s: a phone's terminal.send times out at 30 s and a lost reply is unknown delivery, so the
// held Enter leaves room for the launch-composer wait and relay latency.
const MAX_KEY_EVENT_BURST_SUBMIT_DELAY_MS = 20_000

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

import {
  AGENT_PROMPT_POST_PASTE_SUBMIT_DELAY_MS,
  AGENT_PROMPT_SUBMIT,
  getAgentPromptSubmitDelayMs,
  resolveAgentPromptSubmitDelayForAgent
} from '../../../../shared/agent-launch/startup/agent-prompt-injection'
import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'
import type {
  RuntimeTerminalPromptSubmit,
  RuntimeTerminalPromptSubmitHold
} from '../../../../shared/terminal/runtime/runtime-terminal-send-contract'
import type { RuntimeVisibleTerminalState } from '../records/runtime-terminal-state-records'
import { waitForAgentPromptDelay, waitForAgentPromptPromise } from './agent-prompt-signals'
import type { AgentPromptActivity } from './agent-prompt-submission-verification'

const MAX_ANTIGRAVITY_EMPTY_COMPOSER_REPASTES = 1
const ANTIGRAVITY_EMPTY_COMPOSER_MIN_SETTLE_MS = 1500

export type AgentPromptSubmitGuardResult = {
  held: RuntimeTerminalPromptSubmitHold | null
  checkNow: ((current: AgentPromptActivity) => RuntimeTerminalPromptSubmitHold | null) | null
  screen: RuntimeVisibleTerminalState | null
}

/** Runs post-paste settle, submit guards, bounded Antigravity empty-composer re-paste, and Enter write. */
export async function deliverPastedAgentPromptSubmit(args: {
  initialPastedAt: number
  renderGate: { wait(): Promise<RuntimeTerminalPromptSubmit['renderWait']> } | null
  composerReady?: boolean
  pasteIngestMs: number
  pasteByteLength: number
  prompt: string | undefined
  writeHostPlatform: NodeJS.Platform
  signal: AbortSignal
  suffixFailureError?: string
  readAgent: () => TerminalAgent | null
  readLaunchWatch: () => Promise<unknown>
  guardSubmit: () => Promise<AgentPromptSubmitGuardResult>
  assertWritable: () => void
  readActivity: () => AgentPromptActivity
  catchUpPermissionIfLagging: (baseline: AgentPromptActivity) => Promise<void> | null
  assertSubmitSafe: (baseline: AgentPromptActivity) => void
  classifyAntigravityComposer: (
    baseline: AgentPromptActivity,
    screen: RuntimeVisibleTerminalState | null
  ) => 'empty' | 'stale' | 'ready'
  rearmRenderGate: () => { wait(): Promise<RuntimeTerminalPromptSubmit['renderWait']> } | null
  writePaste: (canDispatch: () => boolean) => boolean | Promise<boolean>
  onRepasted?: () => void
  writeSubmit: (bytes: string, canDispatch: () => boolean) => boolean | Promise<boolean>
  onSubmitWritten?: () => void
}): Promise<{
  baseline: AgentPromptActivity
  pastedAt: number
  pasteWrites: number
  enteredAt: number
  renderWait: RuntimeTerminalPromptSubmit['renderWait']
  withheldFor: RuntimeTerminalPromptSubmitHold | null
}> {
  let renderGate = args.renderGate
  let pastedAt = args.initialPastedAt
  let pasteWrites = 1
  let renderWait: RuntimeTerminalPromptSubmit['renderWait']

  for (let pasteAttempt = 0, confirmedEmpty = false, refreshedStale = false, skipWait = false; ;) {
    if (!skipWait) {
      if (renderGate) {
        renderWait = await waitForAgentPromptPromise(renderGate.wait(), args.signal)
      } else if (args.composerReady) {
        await waitForAgentPromptDelay(
          AGENT_PROMPT_POST_PASTE_SUBMIT_DELAY_MS + args.pasteIngestMs,
          args.signal
        )
      } else {
        await waitForAgentPromptPromise(args.readLaunchWatch(), args.signal)
        const submitDelayMs = args.prompt
          ? resolveAgentPromptSubmitDelayForAgent(
              args.writeHostPlatform,
              args.prompt,
              args.readAgent()
            )
          : getAgentPromptSubmitDelayMs(args.writeHostPlatform, args.pasteByteLength)
        await waitForAgentPromptDelay(submitDelayMs, args.signal)
      }
    }
    skipWait = false
    const submitGuard = await args.guardSubmit()
    let withheldFor = submitGuard.held
    args.assertWritable()
    let baseline = args.readActivity()
    // A withheld Enter leaves the pasted brief for the caller to report, not a failed send.
    if (withheldFor) {
      return { baseline, pastedAt, pasteWrites, enteredAt: 0, renderWait, withheldFor }
    }
    const submitCatchUp = args.catchUpPermissionIfLagging(baseline)
    if (submitCatchUp) {
      await submitCatchUp
      args.assertWritable()
      baseline = args.readActivity()
    }
    withheldFor = submitGuard.checkNow?.(baseline) ?? null
    if (withheldFor) {
      return { baseline, pastedAt, pasteWrites, enteredAt: 0, renderWait, withheldFor }
    }
    args.assertSubmitSafe(baseline)
    const canDispatch = () => {
      // A prior write can hold the queue while a dialog paints or the user types.
      args.assertWritable()
      baseline = args.readActivity()
      withheldFor = submitGuard.checkNow?.(baseline) ?? null
      if (withheldFor) {
        return false
      }
      args.assertSubmitSafe(baseline)
      return true
    }
    if (pasteAttempt < MAX_ANTIGRAVITY_EMPTY_COMPOSER_REPASTES) {
      const composerState = args.classifyAntigravityComposer(baseline, submitGuard.screen)
      if (composerState === 'stale' && !refreshedStale) {
        refreshedStale = true
        skipWait = true
        continue
      }
      if (composerState === 'empty') {
        // Wait through MIN_SETTLE even after unrelated post-mount output, so a slow paste echo is never doubled.
        const remainingSettleMs = !confirmedEmpty
          ? ANTIGRAVITY_EMPTY_COMPOSER_MIN_SETTLE_MS - (Date.now() - pastedAt)
          : 0
        if (remainingSettleMs > 0) {
          confirmedEmpty = true
          skipWait = true
          await waitForAgentPromptDelay(remainingSettleMs, args.signal)
          continue
        }
        renderGate = args.rearmRenderGate()
        let refreshComposer = false
        const pasted = args.writePaste(() => {
          if (!canDispatch()) {
            return false
          }
          refreshComposer =
            args.classifyAntigravityComposer(baseline, submitGuard.screen) !== 'empty'
          return !refreshComposer
        })
        if (!(typeof pasted === 'boolean' ? pasted : await pasted)) {
          if (refreshComposer) {
            skipWait = true
            continue
          }
          if (withheldFor) {
            return { baseline, pastedAt, pasteWrites, enteredAt: 0, renderWait, withheldFor }
          }
          throw new Error('terminal_not_writable')
        }
        args.onRepasted?.()
        pasteAttempt += 1
        pasteWrites += 1
        pastedAt = Date.now()
        confirmedEmpty = false
        refreshedStale = false
        continue
      }
    }
    const submitted = args.writeSubmit(AGENT_PROMPT_SUBMIT, canDispatch)
    if (!(typeof submitted === 'boolean' ? submitted : await submitted)) {
      if (withheldFor) {
        return { baseline, pastedAt, pasteWrites, enteredAt: 0, renderWait, withheldFor }
      }
      throw new Error(args.suffixFailureError ?? 'terminal_not_writable')
    }
    const enteredAt = Date.now()
    args.onSubmitWritten?.()
    return { baseline, pastedAt, pasteWrites, enteredAt, renderWait, withheldFor: null }
  }
}

import type { TerminalHoldReason } from '#shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
/** Deliver text the startup command cannot carry: stdin prompts, long/multiline text and reused terminals.
 * Reuse worker readiness and sendTerminalAgentPrompt for serialized, generation-fenced bracketed paste and per-agent Enter timing across local, WSL and SSH. */

import { randomUUID } from 'node:crypto'
import { AGENT_READY_TIMEOUT_MS } from './agent-launch-readiness-budget'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { RuntimeTerminalWait } from '../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { requiresVerifiedForegroundAgent } from '#shared/agent-status/process/agent-process-recognition'
import { isAgentPromptStalledError } from '../../../terminal/input/agent-prompt-submission-verification'
import {
  waitForLaunchedAgentComposer,
  type TerminalReadinessCreation,
  type LaunchedAgentReadinessRuntime
} from '../../../terminal/wait/launched-agent-composer-readiness'
import type { TerminalInputPart } from '../../../terminal/input/terminal-input-part'
import {
  waitForAgentPromptDelay,
  assertAgentPromptRequestActive
} from '../../../terminal/input/agent-prompt-signals'
import {
  createLaunchedAgentWriteGuard,
  type LaunchedAgentWriteGuardRuntime,
  type LaunchedAgentWriteOwnership,
  type UnprovableHostPolicy
} from '../../../terminal/wait/launched-agent-write-guard'

/** How often a launch re-checks a blocking prompt the user may still dismiss. */
const BLOCKED_RECHECK_MS = 1_000
/** Allow a pre-paste keystroke (such as Esc dismissing a modal picker) to settle before pasting. */
const PRE_PASTE_KEY_SETTLE_MS = 100

export type TerminalPromptRuntime = LaunchedAgentReadinessRuntime &
  LaunchedAgentWriteGuardRuntime & {
    parts: { input: Pick<TerminalInputPart, 'sendTerminalAgentPrompt'> }
  }

type ReadinessClock = { now: () => number; sleep: (ms: number) => Promise<void> }

const REAL_CLOCK: ReadinessClock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
}

/** Wait through user-dismissable trust/update prompts within one budget; never paste while a dialog remains.
 *  `readinessDeadline` is the shared launch deadline, so proof acquired before this wait cannot
 *  stack another full budget on top of it. */
async function waitThroughBlockingPrompts(
  runtime: LaunchedAgentReadinessRuntime,
  handle: string,
  agent: TuiAgent,
  freshLaunch: boolean,
  clock: ReadinessClock,
  signal: AbortSignal | undefined,
  terminalCreation?: TerminalReadinessCreation,
  readinessDeadline?: number
): Promise<RuntimeTerminalWait | null> {
  const deadline = readinessDeadline ?? clock.now() + AGENT_READY_TIMEOUT_MS
  for (;;) {
    const remaining = deadline - clock.now()
    if (remaining <= 0) {
      return null
    }
    // At least 1 ms: the terminal wait reads 0 as "use the 5-minute default", and a late sleep can
    // land past the deadline.
    const timeoutMs = Math.max(1, remaining)
    const wait = freshLaunch
      ? await waitForLaunchedAgentComposer(
          runtime,
          handle,
          agent,
          timeoutMs,
          signal,
          terminalCreation
        )
      : // A reused pane was not freshly launched: its composer marker may be long gone.
        await runtime.parts.input.waitForTerminal(handle, {
          condition: 'tui-idle',
          timeoutMs,
          ...(signal ? { signal } : {})
        })
    const remainingAfter = deadline - clock.now()
    if (!wait?.blockedReason || wait.satisfied || remainingAfter <= BLOCKED_RECHECK_MS) {
      return wait ?? null
    }
    await (signal && clock === REAL_CLOCK
      ? waitForAgentPromptDelay(BLOCKED_RECHECK_MS, signal)
      : clock.sleep(BLOCKED_RECHECK_MS))
    assertAgentPromptRequestActive(signal)
  }
}

export async function writePrePastePrefix(args: {
  beforePaste?: (ptyId: string) => Promise<string | undefined>
  ptyId: string | null
  write: (ptyId: string, data: string) => void
  beforeWrite: (ptyId: string) => Promise<void> | void
  clock?: ReadinessClock
  signal?: AbortSignal
}): Promise<void> {
  const { beforePaste, ptyId, signal } = args
  if (!beforePaste || !ptyId) {
    return
  }
  assertAgentPromptRequestActive(signal)
  const prefix = await beforePaste(ptyId).catch(() => undefined)
  if (!prefix) {
    return
  }
  assertAgentPromptRequestActive(signal)
  await args.beforeWrite(ptyId)
  args.write(ptyId, prefix)
  await (args.clock ?? REAL_CLOCK).sleep(PRE_PASTE_KEY_SETTLE_MS)
  assertAgentPromptRequestActive(signal)
}

/** Report whether text reached the pane without failing an already-running launch.
 * A stalled post-write verification still means delivered; reporting not-delivered invites a duplicate turn. */
export async function deliverTerminalAgentLaunchPrompt(args: {
  onHold?: (reason: TerminalHoldReason) => void
  runtime: TerminalPromptRuntime
  handle: string
  agent: TuiAgent
  /** False for a reused terminal, whose agent was already running before this launch. */
  freshLaunch: boolean
  manualContinuation?: { unconfirmed: () => void }
  terminalCreation?: TerminalReadinessCreation
  text: string
  /** See `createLaunchedAgentWriteGuard`; default `refuse`. */
  unprovableHost?: UnprovableHostPolicy
  /** Verified-only ownership pinned before the wait; a replacement process never takes the paste or Enter. */
  initialOwnership?: LaunchedAgentWriteOwnership
  /** The launch's one readiness deadline, shared with any foreground proof acquired before this call. */
  readinessDeadline?: number
  clock?: ReadinessClock
  /** Aborting ends the readiness wait and refuses the paste; text already handed over stays so. */
  signal?: AbortSignal
  beforePaste?: (ptyId: string) => Promise<string | undefined>
  writeBeforePaste?: (ptyId: string, data: string) => void
  /** Leaves the text out while the input box holds unsent text. */
  refuseComposerDraft?: boolean
  assertBeforePromptWrite?: () => void
  assertContinuation?: () => void
}): Promise<boolean> {
  if (args.text.trim().length === 0) {
    return false
  }
  // Check before paste and Enter: a ready signal may belong to a shell after the agent exits.
  const guard = createLaunchedAgentWriteGuard(args.runtime, args.agent, {
    onHold: args.onHold,
    unprovableHost: args.unprovableHost,
    ...(args.initialOwnership ? { initialOwnership: args.initialOwnership } : {})
  })
  const { assertBeforePromptWrite, assertContinuation } = args
  const checkWrite = async (ptyId: string) => {
    await guard.beforeWrite(ptyId)
    assertBeforePromptWrite?.()
    assertContinuation?.()
  }
  let prePasteRan = false
  const beforeWrite = async (ptyId: string) => {
    await checkWrite(ptyId)
    if (!prePasteRan && args.beforePaste && args.writeBeforePaste) {
      prePasteRan = true
      await writePrePastePrefix({
        beforePaste: args.beforePaste,
        ptyId,
        write: args.writeBeforePaste,
        beforeWrite: checkWrite,
        clock: args.clock,
        signal: args.signal
      })
      // Prefix awaits and settles before the prompt write; re-check the same process for that write.
      await checkWrite(ptyId)
    }
  }
  let ready = false
  // Once Enter left, a later throw (an abort during verification) cannot unsend the text.
  let submitted = false
  // An OpenCode or OMP held-prompt retry outlives the send and still writes through the guard.
  let heldPromptRetry: Promise<void> | undefined
  const clock = args.clock ?? REAL_CLOCK
  try {
    const wait = await waitThroughBlockingPrompts(
      args.runtime,
      args.handle,
      args.agent,
      args.freshLaunch,
      clock,
      args.signal,
      args.terminalCreation,
      args.readinessDeadline
    )
    // An unsatisfied wait does not authorize pasting into a dialog, dead process or unready agent.
    if (!wait) {
      console.warn(
        '[agent-launch] the terminal agent did not become ready before its shared readiness deadline; its launch prompt was not delivered'
      )
      return false
    }
    if (!wait.satisfied) {
      args.onHold?.(wait.blockedReason ? 'launch_dialog' : 'launch_unready')
      console.warn(
        `[agent-launch] the terminal agent did not become ready (${wait.status}); its launch prompt was not delivered`
      )
      return false
    }
    if (args.readinessDeadline !== undefined && clock.now() >= args.readinessDeadline) {
      console.warn(
        '[agent-launch] the terminal agent readiness proof arrived after its deadline; its launch prompt was not delivered'
      )
      return false
    }
    ready = true
    const created = args.terminalCreation
    if (assertContinuation && (!created?.ptyId || !created.incarnationId)) {
      args.onHold?.('launch_binding')
      return false
    }
    const sent = await args.runtime.parts.input.sendTerminalAgentPrompt(args.handle, args.text, {
      inputKind: 'launch',
      ...(assertContinuation && {
        expectedBinding: { ptyId: created!.ptyId!, processIncarnation: created!.incarnationId! },
        assertContinuation,
        skipSubmitRetry: !!args.manualContinuation,
        withholdSubmitOnDialog: true
      }),
      // A fresh launch's composer was just seen ready; a reused pane's state is only inferred.
      composerReady: args.freshLaunch,
      ...(args.refuseComposerDraft ? { refuseComposerDraft: true } : {}),
      beforeWrite,
      // Both fields enable queued acceptance; without requestId a slow first turn throws despite written input.
      acceptQueued: true,
      requestId: randomUUID(),
      // Once handed over, let the pane show progress; the launch receipt does not claim turn observation.
      observationTimeoutMs: args.manualContinuation ? undefined : 0,
      onHeldPromptRetry: (retry) => {
        heldPromptRetry = retry
      },
      ...(args.signal ? { signal: args.signal } : {}),
      onSubmitWritten: () => {
        submitted = true
        args.manualContinuation?.unconfirmed()
      }
    })
    const submit = sent.prompt?.submit
    if (assertContinuation && submit && 'withheldFor' in submit) {
      args.onHold?.(submit.withheldFor === 'terminal-input' ? 'new_input' : 'submit_withheld')
      return false
    }
    if (args.manualContinuation && sent.accepted) {
      args.manualContinuation.unconfirmed()
      return sent.prompt?.stages.includes('turn_started') === true
    }
    return sent.accepted
  } catch (error) {
    if (isAgentPromptStalledError(error) || submitted) {
      args.manualContinuation?.unconfirmed()
      return !args.manualContinuation
    }
    if (!ready) {
      args.onHold?.('launch_unready')
    }
    console.warn(
      '[agent-launch] the terminal agent started, its launch prompt was not delivered',
      ...(requiresVerifiedForegroundAgent(args.agent) ? [] : [error])
    )
    return false
  } finally {
    if (heldPromptRetry) {
      void heldPromptRetry.finally(guard.dispose)
    } else {
      guard.dispose()
    }
  }
}

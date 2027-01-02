import type { TerminalHoldReason } from '#shared/telemetry/schemas/telemetry-automatic-account-switch-event-schemas'
/** Deliver text the startup command cannot carry: stdin prompts, long/multiline text and reused terminals.
 * Reuse worker readiness and sendTerminalAgentPrompt for serialized, generation-fenced bracketed paste and per-agent Enter timing across local, WSL and SSH. */

import { randomUUID } from 'node:crypto'
import { buildAgentPromptPasteBytes } from '#shared/agent-launch/startup/agent-prompt-injection'
import { PluginHookDeniedError } from '../../../../plugins/hooks/plugin-hook-dispatch'
import { AgentPromptBlockedError } from '../../../terminal/input/agent-prompt-permission-hold'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import type { RuntimeTerminalWait } from '../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { isAgentPromptStalledError } from '../../../terminal/input/agent-prompt-submission-verification'
import {
  freshLaunchPtyId,
  waitForLaunchedAgentComposer,
  type TerminalReadinessCreation,
  type LaunchedAgentReadinessRuntime
} from '../../../terminal/wait/launched-agent-composer-readiness'
import type { TerminalInputPart } from '../../../terminal/input/terminal-input-part'
import type { TerminalRecords } from '../../../terminal/records/terminal-records-contract'
import type { PaneAgentsPart } from '../../../agent-session/status/pane-agents-part'
import { isGjcSetupScreen, readGjcLaunchScreen } from '../../../terminal/wait/gjc-launch-screen'
import {
  waitForAgentPromptDelay,
  assertAgentPromptRequestActive
} from '../../../terminal/input/agent-prompt-signals'
import {
  createLaunchedAgentWriteGuard,
  type LaunchedAgentWriteGuardRuntime,
  type UnprovableHostPolicy
} from '../../../terminal/wait/launched-agent-write-guard'

/** The same budget orchestration gives a worker to reach its composer before dispatching to it. */
const AGENT_READY_TIMEOUT_MS = 60_000
/** How often a launch re-checks a blocking prompt the user may still dismiss. */
const BLOCKED_RECHECK_MS = 1_000
/** Allow a pre-paste keystroke (such as Esc dismissing a modal picker) to settle before pasting. */
const PRE_PASTE_KEY_SETTLE_MS = 100

export type TerminalPromptRuntime = LaunchedAgentReadinessRuntime &
  LaunchedAgentWriteGuardRuntime & {
    parts: {
      input: Pick<TerminalInputPart, 'sendTerminalAgentPrompt'> &
        Partial<Pick<TerminalInputPart, 'sendTerminal'>>
      records: Pick<TerminalRecords, 'getLivePtyForHandle' | 'terminalRunFacts'>
      agents: Pick<PaneAgentsPart, 'tuiIdleEvidenceSource'>
    }
  }

type ReadinessClock = { now: () => number; sleep: (ms: number) => Promise<void> }

const REAL_CLOCK: ReadinessClock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms))
}

/** Wait through user-dismissable trust/update prompts within one budget; never paste while a dialog remains. */
async function waitThroughBlockingPrompts(
  runtime: LaunchedAgentReadinessRuntime,
  handle: string,
  agent: TuiAgent,
  freshLaunch: boolean,
  clock: ReadinessClock,
  signal: AbortSignal | undefined,
  terminalCreation?: TerminalReadinessCreation
): Promise<RuntimeTerminalWait | undefined> {
  const deadline = clock.now() + AGENT_READY_TIMEOUT_MS
  for (;;) {
    // At least 1 ms: the terminal wait reads 0 as "use the 5-minute default", and a late sleep can
    // land past the deadline.
    const timeoutMs = Math.max(1, deadline - clock.now())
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
    if (!wait?.blockedReason || wait.satisfied || deadline - clock.now() <= BLOCKED_RECHECK_MS) {
      return wait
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

type TerminalLaunchPromptArgs = {
  onHold?: (reason: TerminalHoldReason) => void
  runtime: TerminalPromptRuntime
  handle: string
  agent: TuiAgent
  /** False for a reused terminal, whose agent was already running before this launch. */
  freshLaunch: boolean
  manualContinuation?: { unconfirmed: () => void }
  terminalCreation?: TerminalReadinessCreation
  text: string
  /** A draft is pasted through the same fresh GJC guard, without Enter. */
  draft?: boolean
  inputSource?: 'desktop'
  /** See `createLaunchedAgentWriteGuard`; default `refuse`. */
  unprovableHost?: UnprovableHostPolicy
  clock?: ReadinessClock
  /** Aborting ends the readiness wait and refuses the paste; text already handed over stays so. */
  signal?: AbortSignal
  beforePaste?: (ptyId: string) => Promise<string | undefined>
  writeBeforePaste?: (ptyId: string, data: string) => void
  /** Leaves the text out while the input box holds unsent text. */
  refuseComposerDraft?: boolean
  assertBeforePromptWrite?: () => void
  assertContinuation?: () => void
}

function hasRequiredGjcLaunchBinding(
  args: TerminalLaunchPromptArgs,
  gjcFresh: boolean,
  ptyId: string | null
): boolean {
  if (!gjcFresh || (ptyId && args.terminalCreation?.incarnationId)) {
    return true
  }
  args.onHold?.('launch_binding')
  return false
}

function launchWaitAllowsPaste(
  wait: RuntimeTerminalWait | undefined,
  onHold: TerminalLaunchPromptArgs['onHold']
): boolean {
  // An unsatisfied wait does not authorize pasting into a dialog, dead process or unready agent.
  if (!wait || wait.satisfied) {
    return true
  }
  onHold?.(wait.blockedReason ? 'launch_dialog' : 'launch_unready')
  console.warn(
    `[agent-launch] the terminal agent did not become ready (${wait.status}); its launch prompt was not delivered`
  )
  return false
}

function gjcPromptChecks(
  args: TerminalLaunchPromptArgs,
  ptyId: string,
  initialRevision: number,
  assertForeground: () => void
) {
  const { records, agents } = args.runtime.parts
  const { tuiIdleEvidenceSource: screen } = agents
  const paint = records.getLivePtyForHandle(args.handle)?.pty.commandPaint
  const screenRevision = paint?.gjcScreenRevision
  let ownWrites = 0
  const readBoundPty = () => {
    const pty = records.getLivePtyForHandle(args.handle)?.pty
    if (pty?.ptyId !== ptyId || pty.incarnationId !== args.terminalCreation?.incarnationId) {
      throw new Error('terminal_handle_stale')
    }
    if (
      records.terminalRunFacts.hasGjcLaunchInput(ptyId, pty.incarnationId) ||
      records.terminalRunFacts.readTextInputRevision(ptyId) !== initialRevision + ownWrites
    ) {
      args.onHold?.('new_input')
      throw new Error('terminal_input_changed')
    }
    return pty
  }
  return {
    assertContinuation: () => {
      args.assertContinuation?.()
      const pty = readBoundPty()
      if (
        pty.commandPaint !== paint ||
        paint?.gjcScreenRevision !== screenRevision ||
        readGjcLaunchScreen(screen, pty, 0) !== 'ready'
      ) {
        args.onHold?.('launch_unready')
        throw new Error('launch_unready')
      }
    },
    onPasteWritten: () => {
      ownWrites += 1
    },
    noteOwnWrite: () => {
      ownWrites += 1
    },
    assertBeforeSubmit: () => {
      args.assertBeforePromptWrite?.()
      args.assertContinuation?.()
      assertForeground()
      const pty = readBoundPty()
      const current = screen.readCaughtUpRuledScreen?.(ptyId)
      if (pty.commandPaint !== paint || !current || isGjcSetupScreen(current.lines)) {
        args.onHold?.('submit_withheld')
        throw new Error('launch_unready')
      }
    }
  }
}

function buildTerminalLaunchPromptSendOptions(
  args: TerminalLaunchPromptArgs,
  context: {
    gjcFresh: boolean
    gjcPtyId: string | null
    initialRevision: number
    beforeWrite: (ptyId: string) => Promise<void>
    assertFreshForeground: () => void
    onHeldPromptRetry: (retry: Promise<void>) => void
    onSubmitWritten: () => void
  }
) {
  const { assertContinuation, terminalCreation: created } = args
  const { gjcFresh, gjcPtyId } = context
  const checks = gjcPtyId
    ? gjcPromptChecks(args, gjcPtyId, context.initialRevision, context.assertFreshForeground)
    : { assertContinuation }
  return {
    inputKind: 'launch' as const,
    ...(args.inputSource ? { inputSource: args.inputSource } : {}),
    ...((assertContinuation || gjcPtyId) && {
      expectedBinding: { ptyId: created!.ptyId!, processIncarnation: created!.incarnationId! },
      withholdSubmitOnDialog: true
    }),
    ...(checks.assertContinuation && {
      ...checks,
      skipSubmitRetry: gjcFresh || !!args.manualContinuation
    }),
    // A fresh launch's composer was just seen ready; a reused pane's state is only inferred.
    composerReady: args.freshLaunch,
    ...(gjcFresh ? { refuseBehindHeldInput: true as const } : {}),
    ...(args.refuseComposerDraft || gjcFresh ? { refuseComposerDraft: true } : {}),
    beforeWrite: context.beforeWrite,
    // Both fields enable queued acceptance; without requestId a slow first turn throws despite written input.
    acceptQueued: true,
    requestId: randomUUID(),
    // Once handed over, let the pane show progress; the launch receipt does not claim turn observation.
    observationTimeoutMs: args.manualContinuation ? undefined : 0,
    onHeldPromptRetry: context.onHeldPromptRetry,
    ...(gjcFresh || args.signal || args.manualContinuation || args.onHold
      ? {
          signal: args.signal,
          onSubmitWritten: context.onSubmitWritten
        }
      : {})
  }
}

async function writeGjcLaunchDraft(
  args: TerminalLaunchPromptArgs,
  context: {
    ptyId: string
    initialRevision: number
    beforeWrite: (ptyId: string) => Promise<void>
    assertFreshForeground: () => void
  }
): Promise<boolean> {
  const input = args.runtime.parts.input
  if (!input.sendTerminal) {
    return false
  }
  const checks = gjcPromptChecks(
    args,
    context.ptyId,
    context.initialRevision,
    context.assertFreshForeground
  )
  assertAgentPromptRequestActive(args.signal)
  const draft = await input.sendTerminal(
    args.handle,
    { text: buildAgentPromptPasteBytes(args.text) },
    {
      inputKind: 'launch',
      inputSource: args.inputSource,
      bypassPluginHooks: true,
      requireWriteSettlement: true,
      refuseBehindHeldInput: true,
      signal: args.signal,
      beforeWrite: async (ptyId) => {
        assertAgentPromptRequestActive(args.signal)
        await context.beforeWrite(ptyId)
        assertAgentPromptRequestActive(args.signal)
        checks.assertContinuation()
      },
      afterWrite: () => {
        checks.noteOwnWrite()
      }
    }
  )
  return draft.accepted
}

/** Report whether text reached the pane without failing an already-running launch.
 * A stalled post-write verification still means delivered; reporting not-delivered invites a duplicate turn. */
export async function deliverTerminalAgentLaunchPrompt(
  args: TerminalLaunchPromptArgs
): Promise<boolean> {
  if (args.text.trim().length === 0) {
    return false
  }
  const gjcFresh = args.freshLaunch && args.agent === 'gajae-code'
  // Check before paste and Enter: a ready signal may belong to a shell after the agent exits.
  const guard = createLaunchedAgentWriteGuard(args.runtime, args.agent, {
    onHold: args.onHold,
    freshGjc: gjcFresh,
    unprovableHost: gjcFresh ? 'refuse' : args.unprovableHost
  })
  const { assertBeforePromptWrite, assertContinuation, terminalCreation } = args
  const gjcPtyId = gjcFresh ? freshLaunchPtyId(args.handle, terminalCreation) : null
  const facts = args.runtime.parts.records.terminalRunFacts
  const launchRevision = gjcPtyId
    ? facts.readTextInputRevision(gjcPtyId) - facts.readGjcSetupKeyCount(gjcPtyId)
    : 0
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
    }
  }
  let ready = false
  // A fresh GJC launch must not repeat Enter if its receipt is lost.
  const acceptAfterEnter = gjcFresh || args.signal || args.manualContinuation
  let submitted = false
  // An OpenCode or OMP held-prompt retry outlives the send and still writes through the guard.
  let heldPromptRetry: Promise<void> | undefined
  try {
    if (!hasRequiredGjcLaunchBinding(args, gjcFresh, gjcPtyId)) {
      return false
    }
    const wait = await waitThroughBlockingPrompts(
      args.runtime,
      args.handle,
      args.agent,
      args.freshLaunch,
      args.clock ?? REAL_CLOCK,
      args.signal,
      args.terminalCreation
    )
    if (!launchWaitAllowsPaste(wait, args.onHold) || (gjcFresh && !wait)) {
      return false
    }
    ready = true
    if (assertContinuation && (!terminalCreation?.ptyId || !terminalCreation.incarnationId)) {
      args.onHold?.('launch_binding')
      return false
    }
    const initialRevision = gjcPtyId ? launchRevision + facts.readGjcSetupKeyCount(gjcPtyId) : 0
    if (args.draft) {
      return gjcPtyId
        ? await writeGjcLaunchDraft(args, {
            ptyId: gjcPtyId,
            initialRevision,
            beforeWrite: checkWrite,
            assertFreshForeground: guard.assertFreshForeground
          })
        : false
    }
    const sendOptions = buildTerminalLaunchPromptSendOptions(args, {
      gjcFresh,
      gjcPtyId,
      initialRevision,
      beforeWrite,
      assertFreshForeground: guard.assertFreshForeground,
      onHeldPromptRetry: (retry) => {
        heldPromptRetry = retry
      },
      onSubmitWritten: () => {
        submitted = true
        args.manualContinuation?.unconfirmed()
      }
    })
    const sent = await args.runtime.parts.input.sendTerminalAgentPrompt(
      args.handle,
      args.text,
      sendOptions
    )
    const submit = sent.prompt?.submit
    if ((assertContinuation || gjcFresh) && submit && 'withheldFor' in submit) {
      args.onHold?.(submit.withheldFor === 'terminal-input' ? 'new_input' : 'submit_withheld')
      return false
    }
    if (args.manualContinuation && sent.accepted) {
      args.manualContinuation.unconfirmed()
      return sent.prompt?.stages.includes('turn_started') === true
    }
    return sent.accepted
  } catch (error) {
    if ((!gjcFresh && isAgentPromptStalledError(error)) || (submitted && acceptAfterEnter)) {
      args.manualContinuation?.unconfirmed()
      return !args.manualContinuation
    }
    if (!ready) {
      args.onHold?.('launch_unready')
    } else if (args.onHold) {
      args.onHold(launchPromptFailureReason(error, submitted))
    }
    console.warn(
      '[agent-launch] the terminal agent started, its launch prompt was not delivered',
      error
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

function launchPromptFailureReason(error: unknown, submitted: boolean): TerminalHoldReason {
  const code = error instanceof Error ? error.message : undefined
  if (submitted) {
    return 'send_after_enter'
  }
  if (error instanceof PluginHookDeniedError) {
    return 'send_plugin_denied'
  }
  if (code === 'agent_prompt_blocked') {
    const source = error instanceof AgentPromptBlockedError && error.source
    return source ? `send_permission_${source}` : 'send_permission'
  }
  if (code === 'terminal_handle_stale') {
    return 'launch_binding'
  }
  if (
    code === 'terminal_not_writable' ||
    code === 'terminal_not_found' ||
    code === 'terminal_gone' ||
    code === 'terminal_exited'
  ) {
    return 'send_not_writable'
  }
  return 'send_failed'
}

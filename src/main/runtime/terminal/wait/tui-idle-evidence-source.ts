// Gathers each tui-idle evaluation's evidence from runtime state; tui-idle-evidence.ts ranks it.
import type { AgentStatus } from '../../../../shared/agent-status/title/agent-title-core'
import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import {
  antigravityComposerHoldsDraft,
  antigravityScreenLinesHoldDraft,
  isAntigravityEmptyIdleComposer
} from '../../../../shared/terminal/input/antigravity-composer'
import type { TerminalCursorContext } from '../../../../shared/terminal/input/terminal-composer-draft'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import {
  detectTerminalWaitBlockedReason,
  isKnownReadyPromptBody,
  isQuietReadyScreenBody
} from './terminal-wait-detection'
import { readScreenInputVeto, type RuledScreen } from './screen-input-veto'
import { screenClearsBlockedTail } from './blocked-tail-screen-clear'
import {
  detectPaneAntigravityAnnouncement,
  isAntigravityProgramSigningIn
} from './antigravity-readiness-screen'
import { isProgramSignInWaitScreen } from './program-sign-in-screen'
import {
  evaluateAgentStateRules,
  readsTrustedScreen,
  type AgentStateVerdict
} from '../../agent-state-rules/agent-state-rules-engine'
import type { TuiIdleHookTurn } from './tui-idle-hook-lane'
import {
  hasTerminalAgentPainted,
  hasTerminalCommandPainted,
  isCurrentCommandReport,
  isCurrentCommandStatus,
  isCurrentFirstPartyReport,
  isShellInFront
} from '../input/terminal-command-paint-record'
import { resolveTerminalTitlePolicyAgentType } from '../../../../shared/agent-status/title/terminal-title-agent-type'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import { titleCommandLaunchesInteractiveTui } from '../../../../shared/agent-status/title/interactive-agent-title-command'
import { isPagerProcess } from '../../../../shared/agent-status/process/pager-process-detection'
import { hasExplicitIdleTitle } from './tui-idle-evidence'
import type {
  FirstPartyAgentStatus,
  TuiIdleEvaluationInput,
  TuiIdleEvidenceRecord
} from './tui-idle-evidence'

/** The runtime state every tui-idle site reads its evidence from. */
export type TuiIdleEvidenceSource = {
  quiescenceMs: number
  getAdoptedPtyIdleStatus(pty: RuntimePtyWorktreeRecord): AgentStatus | null
  getPaneAgent(ptyId: string | null | undefined): TuiAgent | null
  getFirstPartyAgentStatus(ptyId: string | null | undefined): FirstPartyAgentStatus
  /** The hook server's fresh row for the pane's main agent; absent on a host with no store. */
  getHookTurn?(ptyId: string, agent: TuiAgent): TuiIdleHookTurn | null
  readScreenLines(ptyId: string | null | undefined): readonly string[] | null
  /** The painted grid on the PTY's own size, which only agents whose rules read the trusted
   *  screen, and screen vetoes, use. Absent, they have no trustworthy screen. */
  readRuledScreen?(ptyId: string | null | undefined): RuledScreen | null
  /** Same ruled grid only once it has applied every PTY chunk; clears in-place dismissed banners immediately. */
  readCaughtUpRuledScreen?(ptyId: string): RuledScreen | null
  /** Fresh cached provider visible screen lines when the headless mirror is skipped (provider-preferred PTYs). */
  readProviderScreenLines?(ptyId: string | null | undefined): readonly string[] | null
  /** The PTY's quiet clock: its last output, else when main began receiving its silent stream. */
  getOutputClockAt?(ptyId: string | null | undefined): number | null
  /** Whether mail delivery would type into this pane now (drafts, prompts and overlays hold it). */
  isSettledForDelivery?(ptyId: string): boolean
  /** Whether the caught-up screen's cursor rests in a composer with no typed text and no prompt is up. */
  hasEmptyInputComposer?(ptyId: string): boolean
  /** The rows around the cursor of a screen model caught up on every PTY chunk; null when unknown. */
  readCursorLineContext?(ptyId: string, rowsAroundCursor?: number): TerminalCursorContext | null
  hasUnexpectedLaunchComposerText?(
    ptyId: string,
    readScreen?: () => readonly string[] | null
  ): boolean
  /** The foreground process a poll read during the pane's current quiet stretch; absent before any
   *  such read, and once output has moved on. Only the idle polls supply it. */
  getQuietForegroundProcess?(ptyId: string | null | undefined): string | null
  /** The settled screen when it proves the tail's blocked text a dialog erased in place; null keeps the tail. */
  readScreenClearingBlockedTail?(ptyId: string): string | null
}

/** One clock per terminal, read by ptyId. */
export function outputClockOf(
  source: Pick<TuiIdleEvidenceSource, 'getOutputClockAt'>,
  record: { ptyId: string | null; lastOutputAt: number | null }
): number | null {
  return source.getOutputClockAt?.(record.ptyId) ?? record.lastOutputAt
}

function evidenceRecord(
  source: TuiIdleEvidenceSource,
  record: TuiIdleEvidenceRecord & { ptyId: string | null }
): TuiIdleEvidenceRecord {
  return {
    lastAgentStatus: record.lastAgentStatus,
    lastOscTitle: record.lastOscTitle,
    lastOutputAt: outputClockOf(source, record)
  }
}

// Why per agent: every other agent keeps the live screen its rules were recorded against.
// Why read once: several lanes consult the rules, and one evaluation sees one screen.
function screenReader(
  source: TuiIdleEvidenceSource,
  agent: TuiAgent | null,
  ptyId: string | null | undefined,
  readRuled?: () => RuledScreen | null
): () => readonly string[] | null {
  let lines: readonly string[] | null | undefined
  const read = readsTrustedScreen(agent)
    ? () => (readRuled ? readRuled() : (source.readRuledScreen?.(ptyId) ?? null))?.lines ?? null
    : () => source.readScreenLines(ptyId)
  return () => (lines === undefined ? (lines = read()) : lines)
}

function readAgentRuleVerdict(
  agent: TuiAgent | null,
  record: TuiIdleEvidenceRecord,
  readScreenLines: () => readonly string[] | null,
  waitText: () => string
): AgentStateVerdict | null {
  return evaluateAgentStateRules(agent, {
    readScreenLines,
    readText: () => waitText().toLowerCase(),
    readTitleStatus: () => record.lastAgentStatus,
    hasOutputClock: record.lastOutputAt !== null
  })
}

function hookTurnReader(
  source: TuiIdleEvidenceSource,
  agent: TuiAgent | null,
  ptyId: string | null | undefined
): (() => TuiIdleHookTurn | null) | undefined {
  return source.getHookTurn && agent && ptyId
    ? () => source.getHookTurn?.(ptyId, agent) ?? null
    : undefined
}

function screenInputVetoReader(
  source: TuiIdleEvidenceSource,
  agent: TuiAgent | null,
  ptyId: string | null | undefined,
  readRuled?: () => RuledScreen | null
): () => boolean | null {
  // Why memoized: the OMP lane and the veto over the verdict both ask within one evaluation.
  let read = false
  let veto: boolean | null = null
  return () => {
    if (!read) {
      veto = readScreenInputVeto(
        agent,
        readRuled ?? (() => source.readRuledScreen?.(ptyId) ?? null)
      )
      read = true
    }
    return veto
  }
}

function lazyWaitText(readWaitText: () => string): () => string {
  let waitText: string | null = null
  return () => (waitText ??= readWaitText())
}

/** The agent whose paint corroborates a name-only idle: launch authority first, else the title's
 *  agent, the same fallback `nameOnlyIdleNeedsCorroboration` uses. Why: an adopted pane, or a Claude
 *  run through a command Orca does not recognize, is identified by its title alone; without this the
 *  title required corroboration while the paint check fell back to any visible byte, so a printing
 *  preexec hook could still settle it before the composer existed (STA-14925).
 *
 *  Why only a positively interactive title: a shell title is retained from the command's start, so
 *  `claude --help | less` or `claude -p …` keeps Claude's name while the live process (a pager, a
 *  one-shot) never draws Claude's composer; holding for that composer would wait out the caller's
 *  timeout. The gate therefore needs the title to read as the TUI itself (no pipe or redirect, no
 *  print or informational flag) and the quiet foreground, where a poll has read it, to be something
 *  other than a known non-agent such as a pager. Otherwise the pane keeps the any-visible-byte rule,
 *  as before. Not covered: a title whose tokens name a second agent (`claude --resume codex`), which
 *  the title policy attributes to that agent (STA-14961). */
function paintAgent(
  agent: TuiAgent | null,
  title: string | null | undefined,
  quietForegroundProcess: string | null
): TuiAgent | null {
  if (agent) {
    return agent
  }
  if (!title || isPagerProcess(quietForegroundProcess)) {
    return null
  }
  const fromTitle = resolveTerminalTitlePolicyAgentType(title)
  return isTuiAgent(fromTitle) && titleCommandLaunchesInteractiveTui(title, fromTitle)
    ? fromTitle
    : null
}

export function ptyTuiIdleEvidence(
  source: TuiIdleEvidenceSource,
  pty: RuntimePtyWorktreeRecord,
  readWaitText: () => string,
  acceptsMidTurnInput = false
): TuiIdleEvaluationInput {
  const tailText = lazyWaitText(readWaitText)
  // Why only after a tail block: the screen may clear one (#24187), and a clear tail never pays the read.
  let clearingScreenText: string | null = null
  const waitText = () => clearingScreenText ?? tailText()
  const agent = source.getPaneAgent(pty.ptyId)
  // Memoize screen reads once per evaluation: caughtUp is identical to ruled when caught up.
  let caughtUpScreen: RuledScreen | null | undefined
  const readCaughtUp = (): RuledScreen | null =>
    caughtUpScreen === undefined
      ? (caughtUpScreen = source.readCaughtUpRuledScreen?.(pty.ptyId) ?? null)
      : caughtUpScreen
  let ruledScreen: RuledScreen | null | undefined
  const readRuled = (): RuledScreen | null => {
    if (ruledScreen === undefined) {
      ruledScreen = readCaughtUp() ?? source.readRuledScreen?.(pty.ptyId) ?? null
    }
    return ruledScreen
  }
  const readScreen = screenReader(source, agent, pty.ptyId, readRuled)
  // Why: an agent's own ready report (explicit idle title, adopted idle, first-party done) from a
  // finished command or from before a reattach speaks for a program that may no longer be there.
  const titleIsCurrent = isCurrentCommandStatus(pty, pty.lastOscTitleEpochMs)
  const fullRecord = evidenceRecord(source, pty)
  // Why not with the shell in front: once a command finished, the shell is itself at rest; only an
  // agent's own explicit rest title must not speak for it.
  const statusRetired =
    !titleIsCurrent && !isShellInFront(pty) && fullRecord.lastAgentStatus === 'idle'
  // With the shell in front, an exited agent's rest title must not leave its idle behind either.
  const record =
    titleIsCurrent || !hasExplicitIdleTitle(fullRecord)
      ? fullRecord
      : isShellInFront(pty)
        ? { ...fullRecord, lastOscTitle: null, lastAgentStatus: null }
        : { ...fullRecord, lastOscTitle: null }
  const firstPartyStatus = source.getFirstPartyAgentStatus(pty.ptyId)
  const currentFirstPartyStatus =
    firstPartyStatus && isCurrentFirstPartyReport(pty, firstPartyStatus) ? firstPartyStatus : null
  // Why per agent: Claude's corroboration is its own composer marker, which no shell hook can print.
  const readCommandPainted = () =>
    hasTerminalAgentPainted(
      pty,
      paintAgent(agent, record.lastOscTitle, source.getQuietForegroundProcess?.(pty.ptyId) ?? null)
    )
  // A ready screen speaks only for a command now running that painted it.
  const readScreenPainted = () => !isShellInFront(pty) && readCommandPainted()
  let antigravityDraftRead = false
  let antigravityDraft = false
  const readAntigravityComposerDraft = (): boolean => {
    if (agent !== 'antigravity') {
      return false
    }
    if (!antigravityDraftRead) {
      const cursor = source.readCursorLineContext?.(pty.ptyId) ?? null
      if (cursor !== null) {
        antigravityDraft = antigravityComposerHoldsDraft(cursor)
      } else {
        const providerLines = source.readProviderScreenLines?.(pty.ptyId) ?? null
        antigravityDraft = providerLines !== null && antigravityScreenLinesHoldDraft(providerLines)
      }
      antigravityDraftRead = true
    }
    return antigravityDraft
  }
  return {
    record,
    readTailBlockedReason: () => {
      const tail = tailText()
      const reason = detectTerminalWaitBlockedReason(tail)
      if (reason !== null) {
        clearingScreenText = source.readScreenClearingBlockedTail?.(pty.ptyId) ?? null
        if (clearingScreenText === null && !source.readScreenClearingBlockedTail) {
          const caughtUp = readCaughtUp()
          if (caughtUp && screenClearsBlockedTail(agent, caughtUp.lines)) {
            clearingScreenText = caughtUp.lines.join('\n')
          }
        }
        if (clearingScreenText === null) {
          return reason
        }
      }
      // Dismissible agy announcement cards block tui-idle readiness only, never permission/submit guards (#51191).
      if ((agent !== null && agent !== 'antigravity') || isShellInFront(pty)) {
        return null
      }
      // Why fall back only to caught-up ruled or fresh provider screen lines: after an in-place Esc
      // dismiss on a provider-preferred pane, the append-only tail retains the pre-Esc banner, while
      // an uncaught-up/unrepainted mirror must never hide a live banner (#59684).
      return detectPaneAntigravityAnnouncement(
        agent,
        record.lastOscTitle,
        () =>
          readScreen() ??
          source.readCaughtUpRuledScreen?.(pty.ptyId)?.lines ??
          source.readProviderScreenLines?.(pty.ptyId) ??
          null,
        tail
      )
    },
    // Why the paint fence on screens: a reused pane still shows the previous agent's ready screen
    // until the command now running paints its own.
    readPositiveBodyEvidence: () =>
      (agent !== 'qoder' &&
        agent !== 'qoder-cn' &&
        agent !== 'hermes' &&
        titleIsCurrent &&
        source.getAdoptedPtyIdleStatus(pty) === 'idle') ||
      (isKnownReadyPromptBody(
        waitText(),
        agent,
        readScreen,
        record.lastOutputAt !== null,
        (rowsAroundCursor) => source.readCursorLineContext?.(pty.ptyId, rowsAroundCursor) ?? null
      ) &&
        readScreenPainted()),
    readQuietReadyBodyEvidence: () =>
      isQuietReadyScreenBody(waitText(), agent, readScreen) && readScreenPainted(),
    readAgentRuleVerdict: () => readAgentRuleVerdict(agent, record, readScreen, waitText),
    readScreenInputVeto: screenInputVetoReader(source, agent, pty.ptyId, readRuled),
    readComposerHoldsDraft: agent === 'antigravity' ? readAntigravityComposerDraft : undefined,
    readReusableComposer:
      acceptsMidTurnInput && agent === 'claude'
        ? () => readScreenPainted() && source.hasEmptyInputComposer?.(pty.ptyId) === true
        : acceptsMidTurnInput && agent === 'antigravity'
          ? () => {
              if (!readScreenPainted() || readCaughtUp() == null) {
                return false
              }
              const cursor = source.readCursorLineContext?.(pty.ptyId) ?? null
              return cursor !== null && isAntigravityEmptyIdleComposer(cursor)
            }
          : undefined,
    readLaunchUnexpectedComposerText: source.hasUnexpectedLaunchComposerText
      ? () =>
          !isShellInFront(pty) &&
          hasTerminalCommandPainted(pty) &&
          source.hasUnexpectedLaunchComposerText?.(
            pty.ptyId,
            readsTrustedScreen(agent) ? readScreen : undefined
          ) === true
      : undefined,
    readProgramSignInWaitScreen: () => isProgramSignInWaitScreen(waitText()),
    readProgramSigningIn: (() => {
      let cached: boolean | undefined
      return () =>
        (cached ??=
          (agent === null || agent === 'antigravity') &&
          !isShellInFront(pty) &&
          isAntigravityProgramSigningIn({
            isAntigravity: agent === 'antigravity',
            sessionBoundary: currentFirstPartyStatus?.sessionBoundary === true,
            currentCommandHasWorked:
              pty.lastAgentStatusWorkingStartedAtEpochMs != null &&
              isCurrentCommandReport(pty, pty.lastAgentStatusWorkingStartedAtEpochMs),
            readCaughtUp,
            readRuled,
            waitText
          }))
    })(),
    titleObservedAtEpochMs: pty.lastOscTitleEpochMs,
    agent,
    firstPartyStatus: currentFirstPartyStatus,
    readHookTurn: hookTurnReader(source, agent, pty.ptyId),
    quiescenceMs: source.quiescenceMs,
    readCommandPainted,
    statusRetired
  }
}

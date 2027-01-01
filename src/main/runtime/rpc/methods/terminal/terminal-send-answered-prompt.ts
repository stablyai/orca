import type { z } from 'zod'
import { hookRowAgentPhase } from '#shared/agent-status/lifecycle/agent-transitions'
import { parseAskFromStatus } from '#shared/native-chat/input/native-chat-ask'
import { threadPromptDigest } from '#shared/notifications/thread-snooze'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { TerminalSend } from '#shared/rpc-contract/terminal/terminal-unary-params'
import {
  canAnswerTerminalQuestion,
  readTerminalQuestionAndAnswers,
  TERMINAL_HIDDEN
} from '#shared/terminal/input/terminal-question'
import { sleep } from '#shared/timers/sleep'
import type { OrcaRuntimeService } from '../../../orca-runtime'

// Longer than a question takes to reach the phone. Then keys go through, as what it shows can be late or lost.
const JUST_ASKED_MS = 5_000
// By then the agent shows what the last key did, or it did nothing and can be pressed again.
const ANSWER_LANDS_MS = 2_000
const LOOK_AGAIN_MS = 25
const ESCAPE = '\x1b'

const lastAsked = new Map<string, { question: string; at: number }>()

/** What each terminal's question looked like as it got its last key. */
const lastAnswered = new Map<string, { shown: string; at: number; send: object }>()

/** For a send that turned out not to be written. */
export function forgetTerminalAnswer(ptyId: string, send: object): void {
  if (lastAnswered.get(ptyId)?.send === send) {
    lastAnswered.delete(ptyId)
  }
}

/** Whether the pane has asked this only since. Its agent can report the same question again while it waits. */
function justAsked(paneKey: string, question: string, at: number): boolean {
  const known = lastAsked.get(paneKey)
  const since = known?.question === question ? known.at : at
  lastAsked.set(paneKey, { question, at: since })
  return Date.now() - since < JUST_ASKED_MS
}

const needsPerson = (row: AgentStatusIpcPayload): boolean => hookRowAgentPhase(row) === 'needs-you'

/** For input meant for what a phone showed, checked right before its bytes go out: they answer whatever the
 *  terminal asks by then, which must still be what the person saw. */
export function answeredPromptAssertion(
  params: Pick<
    z.infer<typeof TerminalSend>,
    | 'text'
    | 'requireStartupDialog'
    | 'requireInteractivePrompt'
    | 'interactivePromptSeen'
    | 'screenQuestionSeen'
  >,
  runtime: Pick<OrcaRuntimeService, 'parts'>
): ((ptyId?: string) => void | Promise<void>) | undefined {
  const { requireStartupDialog, requireInteractivePrompt } = params
  const { interactivePromptSeen, screenQuestionSeen } = params
  const { agents, records, screens } = runtime.parts
  if (requireStartupDialog !== undefined) {
    return (ptyId) => {
      if (!ptyId || !agents.claimStartupDialogChoice(ptyId, requireStartupDialog)) {
        throw new Error('terminal_guard_not_writable')
      }
    }
  }
  if (requireInteractivePrompt === undefined && interactivePromptSeen === undefined) {
    return undefined
  }
  const hidden = screenQuestionSeen === TERMINAL_HIDDEN
  // The chat's Stop, which allows nothing.
  const stops = hidden && requireInteractivePrompt === undefined && params.text === ESCAPE
  const answers = !stops && canAnswerTerminalQuestion(params.text ?? '')

  /** The last key a question got, until the screen tells what came of it. */
  const readPendingAnswer = (ptyId: string) => {
    const last = lastAnswered.get(ptyId)
    const screen = last && screens.trustedScreens.read(ptyId)
    return screen && readTerminalQuestionAndAnswers(screen.lines) !== last.shown ? undefined : last
  }

  /** For a terminal whose screen doesn't tell. No question on record proves nothing: a row can lag it. */
  const isUnseenRow = (row: AgentStatusIpcPayload): boolean => {
    const digest = row.interactivePrompt && threadPromptDigest(row.interactivePrompt)
    return (
      interactivePromptSeen !== undefined &&
      Boolean(digest) &&
      digest !== interactivePromptSeen &&
      needsPerson(row) &&
      justAsked(row.paneKey, `${row.stateStartedAt}:${digest}`, row.receivedAt)
    )
  }

  const isUnseenOnScreen = (ptyId: string, question: string | null): boolean => {
    const digest = question && threadPromptDigest(question)
    if (digest && digest !== screenQuestionSeen) {
      return justAsked(ptyId, digest, Date.now())
    }
    lastAsked.delete(ptyId)
    return false
  }

  return async (ptyId) => {
    const paneKeys = ptyId ? [...records.collectAgentStatusPaneKeysForPty(ptyId)] : []
    const readRows = () => paneKeys.flatMap((paneKey) => agents.getAgentStatusRowsForPane(paneKey))
    if (!ptyId || (readRows().length === 0 && !agents.getPaneTerminalAgent(ptyId))) {
      return
    }
    if (screenQuestionSeen || readRows().some(needsPerson)) {
      await screens.trustedScreens.catchUp(ptyId)
    }
    // One question takes one answer. Keys pressed apart can arrive together, and the next question is drawn only
    // once the first has landed, so this one waits to see what it would answer. Nothing may be awaited from the
    // last look on, or two could pass at once.
    let waited = false
    let pending = answers ? readPendingAnswer(ptyId) : undefined
    while (pending && Date.now() - pending.at < ANSWER_LANDS_MS) {
      waited = true
      await sleep(LOOK_AGAIN_MS)
      await screens.trustedScreens.catchUp(ptyId)
      pending = readPendingAnswer(ptyId)
    }
    if (waited && pending) {
      throw new Error('terminal_guard_not_writable')
    }
    const rows = readRows()
    const question = agents.askedPrompts.readQuestion(ptyId)
    const named = question ? agents.askedPrompts.named(paneKeys, question) : undefined
    const prompts = (named === undefined ? rows : [named]).flatMap(
      (asked) => asked?.interactivePrompt ?? []
    )
    const answersAnother =
      requireInteractivePrompt !== undefined
        ? (prompts.length > 0 || question) && !prompts.includes(requireInteractivePrompt)
        : // A message, where the chat shows no question.
          hidden && question && !stops && !parseAskFromStatus(prompts[0])
    const answersUnseen =
      screenQuestionSeen !== undefined && !hidden && question !== undefined
        ? isUnseenOnScreen(ptyId, question)
        : rows.map((row) => ({ ...row, ...named })).some(isUnseenRow)
    if (answersAnother || answersUnseen) {
      throw new Error('terminal_guard_not_writable')
    }
    const screen = answers && screens.trustedScreens.read(ptyId)
    const shown = screen && readTerminalQuestionAndAnswers(screen.lines)
    if (shown) {
      lastAnswered.set(ptyId, { shown, at: Date.now(), send: params })
    }
  }
}

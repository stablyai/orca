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
// Why String.raw: the orcad bundle must stay ASCII, and the formatter unescapes regex literals.
const BACKSPACE_KEYS_RE = new RegExp(String.raw`^[\b\x7F]+$`)
const PREVIEW_OPTION_KEY_RE = /^[1-9]$/
const OPTION_ROW_RE = new RegExp(String.raw`^\s*(?:[\u276F\u203A]\s*)?(\d{1,2})\.\s+(.+)$`)
const TRAILING_ELLIPSIS_RE = new RegExp(String.raw`(?:\u2026|\.{3})+$`)
const SUBMIT_TAB_RE = /ready\s+to\s+submit\s+your\s+answers/i
const SUBMIT_ANSWERS_ROW_RE = new RegExp(
  String.raw`^\s*(?:[\u276F\u203A]\s*)?1\.\s+Submit answers\b`,
  'm'
)

type PendingAnswer = { shown: string; at: number; send: object }

export type AnsweredPromptGuard = {
  beforeWrite?: (ptyId?: string) => void | Promise<void>
  afterWrite?: (ptyId: string) => void
  forget: () => void
}

const noop = (): void => {}

export function withAnsweredPromptAfterWrite(
  guard: AnsweredPromptGuard | undefined,
  afterWrite: (() => Promise<void>) | undefined
): ((ptyId: string) => Promise<void>) | undefined {
  const onWrite = guard?.afterWrite
  if (!onWrite && !afterWrite) {
    return undefined
  }
  return async (ptyId: string): Promise<void> => {
    onWrite?.(ptyId)
    await afterWrite?.()
  }
}

export function forgetUnlandedTerminalAnswer(
  guard: AnsweredPromptGuard | undefined,
  result: {
    accepted?: boolean
    writeSettlement?: { outcome?: string; bytesHandedToTransport?: boolean }
  }
): void {
  if (
    !guard ||
    result.accepted === true ||
    (result.writeSettlement?.outcome === 'unverifiable' &&
      result.writeSettlement.bytesHandedToTransport === true)
  ) {
    return
  }
  guard.forget()
}

const lastAsked = new Map<string, { question: string; at: number }>()

/** What each terminal's question looked like as it got its last key. */
const lastAnswered = new Map<string, PendingAnswer>()

/** Whether the pane has asked this only since. Its agent can report the same question again while it waits. */
function justAsked(paneKey: string, question: string, at: number): boolean {
  const known = lastAsked.get(paneKey)
  const since = known?.question === question ? known.at : at
  lastAsked.set(paneKey, { question, at: since })
  return Date.now() - since < JUST_ASKED_MS
}

const needsPerson = (row: AgentStatusIpcPayload): boolean => hookRowAgentPhase(row) === 'needs-you'

const clearsPendingAnswer = (text: string): boolean => BACKSPACE_KEYS_RE.test(text)

const normalizeQuestionText = (text: string): string => text.replace(/\s+/g, '')

function readRenderedOptionLabel(
  answers: string,
  digit: string
): { label: string; truncated: boolean } | null {
  for (const line of answers.split('\n')) {
    const match = OPTION_ROW_RE.exec(line)
    if (match?.[1] === digit) {
      const raw = match[2]!
      const truncated = TRAILING_ELLIPSIS_RE.test(raw)
      const label = normalizeQuestionText(raw.replace(TRAILING_ELLIPSIS_RE, ''))
      return label ? { label, truncated } : null
    }
  }
  return null
}

function isPreviewQuestionShown(
  asked: readonly { interactivePrompt?: string; toolName?: string }[],
  question: string | null | undefined,
  answers: string,
  digit: string
): boolean {
  const shown = question ? normalizeQuestionText(question) : ''
  if (
    !shown ||
    asked.length === 0 ||
    SUBMIT_TAB_RE.test(question ?? '') ||
    SUBMIT_ANSWERS_ROW_RE.test(answers)
  ) {
    return false
  }
  const optionIndex = Number(digit) - 1
  const renderedOption = readRenderedOptionLabel(answers, digit)
  if (!renderedOption) {
    return false
  }
  const parsed: NonNullable<ReturnType<typeof parseAskFromStatus>>[] = []
  for (const entry of asked) {
    if (!entry.interactivePrompt) {
      continue
    }
    const ask = parseAskFromStatus(entry.interactivePrompt, entry.toolName)
    if (!ask) {
      // An un-narrowed approval may be on screen, where digits commit immediately.
      return false
    }
    parsed.push(ask)
  }
  const questions = parsed.flatMap((ask) => ask.questions)
  if (questions.length === 0) {
    return false
  }
  const matched = questions.filter((q) => {
    const text = normalizeQuestionText(q.question)
    return text.length > 0 ? shown.includes(text) : questions.length === 1
  })
  return (
    matched.length > 0 &&
    matched.every((q) => {
      if (q.hasPreviews !== true || optionIndex >= q.options.length) {
        return false
      }
      const expected = normalizeQuestionText(q.options[optionIndex]?.label ?? '')
      return (
        expected.length > 0 &&
        (renderedOption.label.startsWith(expected) ||
          (renderedOption.truncated && expected.startsWith(renderedOption.label)))
      )
    })
  )
}

/** For input meant for what a phone showed, checked right before its bytes go out: they answer whatever the
 *  terminal asks by then, which must still be what the person saw. */
export function answeredPromptAssertion(
  params: Pick<
    z.infer<typeof TerminalSend>,
    | 'text'
    | 'enter'
    | 'inputKind'
    | 'requireStartupDialog'
    | 'requireInteractivePrompt'
    | 'interactivePromptSeen'
    | 'screenQuestionSeen'
  >,
  runtime: Pick<OrcaRuntimeService, 'parts'>
): AnsweredPromptGuard | undefined {
  const { requireStartupDialog, requireInteractivePrompt } = params
  const { interactivePromptSeen, screenQuestionSeen } = params
  const { agents, records, screens } = runtime.parts
  if (requireStartupDialog !== undefined) {
    return {
      beforeWrite: (ptyId) => {
        if (!ptyId || !agents.claimStartupDialogChoice(ptyId, requireStartupDialog)) {
          throw new Error('terminal_guard_not_writable')
        }
      },
      forget: noop
    }
  }
  const text = params.text ?? ''
  if (requireInteractivePrompt === undefined && interactivePromptSeen === undefined) {
    if (params.inputKind === 'query-reply' || params.enter === true || !clearsPendingAnswer(text)) {
      return undefined
    }
    let pendingBeforeEdit: PendingAnswer | undefined
    return {
      beforeWrite: (ptyId) => {
        pendingBeforeEdit = ptyId ? lastAnswered.get(ptyId) : undefined
      },
      afterWrite: (ptyId) => {
        if (pendingBeforeEdit && lastAnswered.get(ptyId) === pendingBeforeEdit) {
          lastAnswered.delete(ptyId)
          pendingBeforeEdit = undefined
        }
      },
      forget: noop
    }
  }
  const hidden = screenQuestionSeen === TERMINAL_HIDDEN
  // The chat's Stop, which allows nothing.
  const stops =
    hidden && requireInteractivePrompt === undefined && params.enter !== true && text === ESCAPE
  const answers = !stops && (params.enter === true || canAnswerTerminalQuestion(text))
  const editsPending = !answers && params.inputKind !== 'query-reply' && clearsPendingAnswer(text)

  let recordedPtyId: string | undefined
  let hasWritten = false
  let pendingBeforeEdit: PendingAnswer | undefined

  /** The last key a question got, until the screen tells what came of it. */
  const readPendingAnswer = (ptyId: string): PendingAnswer | undefined => {
    const last = lastAnswered.get(ptyId)
    if (!last || last.send === params) {
      return undefined
    }
    const screen = screens.trustedScreens.read(ptyId)
    if (screen && readTerminalQuestionAndAnswers(screen.lines) !== last.shown) {
      lastAnswered.delete(ptyId)
      return undefined
    }
    return last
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

  return {
    beforeWrite: async (ptyId) => {
      const paneKeys = ptyId ? [...records.collectAgentStatusPaneKeysForPty(ptyId)] : []
      const readRows = () =>
        paneKeys.flatMap((paneKey) => agents.getAgentStatusRowsForPane(paneKey))
      if (!ptyId || (readRows().length === 0 && !agents.getPaneTerminalAgent(ptyId))) {
        return
      }
      if (screenQuestionSeen || lastAnswered.has(ptyId) || readRows().some(needsPerson)) {
        await screens.trustedScreens.catchUp(ptyId)
      }
      // One question takes one answer. Keys pressed apart can arrive together, and the next question is drawn only
      // once the first has landed, so this one waits to see what it would answer. Nothing may be awaited from the
      // last look on, or two could pass at once.
      let waited = false
      let pending = readPendingAnswer(ptyId)
      if (answers) {
        while (pending && Date.now() - pending.at < ANSWER_LANDS_MS) {
          waited = true
          await sleep(LOOK_AGAIN_MS)
          await screens.trustedScreens.catchUp(ptyId)
          pending = readPendingAnswer(ptyId)
        }
        if (waited && pending) {
          throw new Error('terminal_guard_not_writable')
        }
        if (pending) {
          lastAnswered.delete(ptyId)
        }
      } else {
        pendingBeforeEdit = editsPending ? pending : undefined
      }
      const rows = readRows()
      const question = agents.askedPrompts.readQuestion(ptyId)
      const named = question ? agents.askedPrompts.named(paneKeys, question) : undefined
      const asked = named === undefined ? rows : named ? [named] : []
      const prompts = asked.flatMap((entry) => entry.interactivePrompt ?? [])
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
      const screen = answers ? screens.trustedScreens.read(ptyId) : null
      const shown = screen && readTerminalQuestionAndAnswers(screen.lines)
      const shownAnswers = shown && question ? shown.slice(question.length + 1) : ''
      const focusesPreview =
        Boolean(shownAnswers) &&
        params.enter !== true &&
        PREVIEW_OPTION_KEY_RE.test(text) &&
        isPreviewQuestionShown(asked, question, shownAnswers, text)
      if (shown && !focusesPreview) {
        recordedPtyId = ptyId
        lastAnswered.set(ptyId, { shown, at: Date.now(), send: params })
      }
    },
    afterWrite: (ptyId) => {
      hasWritten = true
      if (pendingBeforeEdit && lastAnswered.get(ptyId) === pendingBeforeEdit) {
        lastAnswered.delete(ptyId)
        pendingBeforeEdit = undefined
      }
    },
    forget: () => {
      if (!hasWritten && recordedPtyId && lastAnswered.get(recordedPtyId)?.send === params) {
        lastAnswered.delete(recordedPtyId)
      }
    }
  }
}

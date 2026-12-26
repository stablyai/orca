import {
  agentSessionPromptQuestions,
  isAgentSessionQuestionAnswered,
  type AgentSessionQuestionAnswer
} from '../../shared/agent-session/requests/prompts/agent-session-question-answer'
import {
  isUrlApprovalSubject,
  URL_APPROVAL_OPEN_OPTION_ID
} from '../../shared/agent-session/requests/prompts/agent-session-approval-subject'
import type { StructuredPromptItem } from '../../shared/agent-session/view/structured-agent-session-message-projection'
import { dropLastCodePoint, type ChatAttachInputEvent } from './chat-attach-input'
import { selectableApprovalOptions, type PromptUiState } from './chat-attach-prompt-render'
import type { ChatAttachSession } from './chat-attach-session'

export function promptRenderKey(
  prompt: StructuredPromptItem | undefined,
  ui?: Pick<PromptUiState, 'questionIndex'> | null
): string | null {
  return prompt ? `${prompt.itemId}:${prompt.revision}:${ui?.questionIndex ?? 0}` : null
}

const allowsFreeText = (q: { freeTextQuestionId?: string; freeTextInput?: unknown }): boolean =>
  Boolean(q.freeTextQuestionId || q.freeTextInput)

export function createPromptController(args: {
  session: Pick<ChatAttachSession, 'cancel' | 'respondToApproval' | 'respondToQuestion'>
  onRender: () => void
  onRenderNow: () => void
  onNotice: (message: string) => void
  onDetach: () => void
}) {
  const { session, onRender, onRenderNow, onNotice, onDetach } = args
  let ui: PromptUiState | null = null
  let pendingAnswers: AgentSessionQuestionAnswer[] = []

  const questionsOf = (prompt: StructuredPromptItem) =>
    prompt.body.kind === 'question' ? agentSessionPromptQuestions(prompt.body) : []

  const resetQuestionInput = (prompt: StructuredPromptItem, idx: number): void => {
    if (!ui || prompt.body.kind !== 'question') {
      return
    }
    const q = questionsOf(prompt)[idx]
    const opensDirectly = Boolean(q && q.options.length === 0 && allowsFreeText(q))
    ui.inputMode = opensDirectly ? 'other-text' : 'none'
    ui.inputText = opensDirectly ? (q?.freeTextInput?.initialValue ?? '') : ''
  }

  const sync = (activePrompt: StructuredPromptItem | undefined): PromptUiState | null => {
    if (!activePrompt) {
      ui = null
      pendingAnswers = []
      return null
    }
    if (ui?.itemId !== activePrompt.itemId) {
      ui = {
        itemId: activePrompt.itemId,
        questionIndex: 0,
        selectedIndex: 0,
        multiSelected: new Set(),
        inputMode: 'none',
        inputText: ''
      }
      pendingAnswers = []
      resetQuestionInput(activePrompt, 0)
    }
    return ui
  }

  const advanceQuestion = (
    prompt: StructuredPromptItem,
    total: number,
    answer: AgentSessionQuestionAnswer
  ): void => {
    pendingAnswers = [...pendingAnswers.filter((a) => a.questionId !== answer.questionId), answer]
    if (ui && ui.questionIndex + 1 < total) {
      ui.questionIndex += 1
      ui.selectedIndex = 0
      ui.multiSelected.clear()
      resetQuestionInput(prompt, ui.questionIndex)
      return
    }
    void session.respondToQuestion(prompt, pendingAnswers)
  }

  const chooseApproval = (prompt: StructuredPromptItem, idx: number): void => {
    if (!ui || prompt.body.kind !== 'approval') {
      return
    }
    const opts = selectableApprovalOptions(prompt.body)
    const opt = opts[idx]
    if (!opt) {
      return
    }
    if (isUrlApprovalSubject(prompt.body.subject) && opt.id === URL_APPROVAL_OPEN_OPTION_ID) {
      onNotice(`Open this sign-in link in Orca Desktop or Mobile: ${prompt.body.subject.url}`)
      return
    }
    if (prompt.body.declineFeedback && opt.intent === 'reject_once') {
      ui.selectedIndex = idx
      ui.inputMode = 'decline-feedback'
      ui.inputText = ''
      return
    }
    void session.respondToApproval(prompt, opt.id)
  }

  const moveIndex = (len: number, dir: 'up' | 'down'): void => {
    if (ui && len > 0) {
      ui.selectedIndex = (ui.selectedIndex + (dir === 'up' ? -1 : 1) + len) % len
    }
  }

  const handleKey = (
    prompt: StructuredPromptItem,
    event: ChatAttachInputEvent,
    renderedPromptKey: string | null
  ): void => {
    if (event.type === 'ctrl' && (event.key === 'd' || event.key === 'q')) {
      onDetach()
      return
    }
    const cur = sync(prompt)
    if (!cur) {
      return
    }
    // Never submit a prompt or sub-question the user has not seen rendered on screen yet.
    if (promptRenderKey(prompt, cur) !== renderedPromptKey) {
      onRenderNow()
      return
    }
    if (event.type === 'ctrl' && event.key === 'c') {
      if (cur.inputMode !== 'none') {
        cur.inputMode = 'none'
        cur.inputText = ''
        onRender()
      } else {
        void session.cancel()
      }
      return
    }
    if (cur.inputMode !== 'none') {
      const activeQ =
        prompt.body.kind === 'question'
          ? questionsOf(prompt)[Math.min(cur.questionIndex, questionsOf(prompt).length - 1)]
          : undefined
      const allowMultiline =
        cur.inputMode === 'other-text' && Boolean(activeQ?.freeTextInput?.multiline)
      if (event.type === 'escape') {
        cur.inputMode = 'none'
        cur.inputText = ''
      } else if (event.type === 'backspace') {
        cur.inputText = dropLastCodePoint(cur.inputText)
      } else if (event.type === 'ctrl' && event.key === 'j' && allowMultiline) {
        cur.inputText += '\n'
      } else if (event.type === 'char' || event.type === 'paste') {
        cur.inputText += allowMultiline ? event.text : event.text.replace(/\n/g, ' ')
      } else if (event.type === 'space') {
        cur.inputText += ' '
      } else if (event.type === 'enter') {
        const rawText = cur.inputText
        const mode = cur.inputMode
        cur.inputMode = 'none'
        cur.inputText = ''
        if (mode === 'decline-feedback' && prompt.body.kind === 'approval') {
          const opt = selectableApprovalOptions(prompt.body)[cur.selectedIndex]
          if (opt) {
            const trimmed = rawText.trim()
            void session.respondToApproval(prompt, opt.id, trimmed.length > 0 ? trimmed : undefined)
          }
        } else if (mode === 'other-text' && prompt.body.kind === 'question') {
          const qs = questionsOf(prompt)
          const q = qs[Math.min(cur.questionIndex, qs.length - 1)]
          if (q) {
            if (!q.freeTextInput?.allowEmpty && rawText.trim().length === 0) {
              onNotice('Answer cannot be empty.')
              resetQuestionInput(prompt, cur.questionIndex)
            } else {
              advanceQuestion(prompt, qs.length, {
                questionId: q.id,
                optionIds: q.multiSelect ? Array.from(cur.multiSelected) : [],
                other: rawText
              })
            }
          }
        }
      }
      onRender()
      return
    }
    if (prompt.body.kind === 'approval') {
      const opts = selectableApprovalOptions(prompt.body)
      if (opts.length === 0) {
        if (event.type === 'escape') {
          void session.cancel()
        }
        return
      }
      if (event.type === 'arrow' && (event.dir === 'up' || event.dir === 'down')) {
        moveIndex(opts.length, event.dir)
      } else if (event.type === 'char' && /^[1-9]$/.test(event.text)) {
        const idx = Number(event.text) - 1
        if (idx < opts.length) {
          chooseApproval(prompt, idx)
        }
      } else if (event.type === 'enter' && opts[cur.selectedIndex]) {
        chooseApproval(prompt, cur.selectedIndex)
      }
      onRender()
      return
    }
    const qs = questionsOf(prompt)
    const q = qs[Math.min(cur.questionIndex, qs.length - 1)]
    if (!q) {
      return
    }
    if (event.type === 'arrow' && (event.dir === 'up' || event.dir === 'down')) {
      moveIndex(q.options.length, event.dir)
    } else if (event.type === 'space' && q.multiSelect && q.options[cur.selectedIndex]) {
      const id = q.options[cur.selectedIndex].id
      if (cur.multiSelected.has(id)) {
        cur.multiSelected.delete(id)
      } else {
        cur.multiSelected.add(id)
      }
    } else if (event.type === 'char' && event.text === 'o' && allowsFreeText(q)) {
      cur.inputMode = 'other-text'
      cur.inputText = q.freeTextInput?.initialValue ?? ''
    } else if (event.type === 'char' && event.text === 's' && q.skippable) {
      const empty: AgentSessionQuestionAnswer = { questionId: q.id, optionIds: [] }
      const next = [...pendingAnswers.filter((a) => a.questionId !== q.id), empty]
      const hasAnswered = qs.some((item, i) => {
        const ans = next.find((a) => a.questionId === item.id)
        return i <= cur.questionIndex && ans && isAgentSessionQuestionAnswered(item, ans)
      })
      if (cur.questionIndex + 1 >= qs.length && !hasAnswered) {
        onNotice('At least one question must be answered.')
      } else {
        advanceQuestion(prompt, qs.length, empty)
      }
    } else if (
      !q.multiSelect &&
      q.options.length <= 9 &&
      event.type === 'char' &&
      /^[1-9]$/.test(event.text)
    ) {
      const idx = Number(event.text) - 1
      if (idx < q.options.length) {
        advanceQuestion(prompt, qs.length, { questionId: q.id, optionIds: [q.options[idx].id] })
      }
    } else if (event.type === 'enter') {
      if (q.options.length === 0 && allowsFreeText(q)) {
        cur.inputMode = 'other-text'
        cur.inputText = q.freeTextInput?.initialValue ?? ''
      } else {
        const ids = q.multiSelect
          ? Array.from(cur.multiSelected)
          : q.options[cur.selectedIndex]
            ? [q.options[cur.selectedIndex].id]
            : []
        if (ids.length > 0) {
          advanceQuestion(prompt, qs.length, { questionId: q.id, optionIds: ids })
        }
      }
    }
    onRender()
  }

  return { sync, handleKey, getUi: () => ui }
}

import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { createNonSecureContextUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import {
  promptEnhancementInputError,
  supportsPromptEnhancement,
  type PromptEnhancementFailure,
  type PromptEnhancementResult
} from '../../../../../../shared/native-chat/input/composer/native-chat-prompt-enhancement'
import type { NativeChatComposerNotice } from '../controls/native-chat-composer-notice'
import type { NativeChatPromptEnhanceControl } from '../controls/NativeChatPromptEnhanceButton'
import type { NativeChatComposerSendIntent } from '../submit/native-chat-composer-send-intent'
import type { NativeChatStructuredComposerTransport } from '../submit/native-chat-structured-composer-transport'
import type { NativeChatComposerInput } from './native-chat-composer-input'
import { promptEnhancementFailureText } from './native-chat-prompt-enhancement-copy'

type EnhancementState =
  | { kind: 'loading' }
  | { kind: 'applied'; original: string; text: string }
  | { kind: 'conflict'; text: string }
  | { kind: 'error'; original: string; code: PromptEnhancementFailure }
  | { kind: 'unchanged'; original: string }

export function useNativeChatPromptEnhancement({
  scopeKey,
  draft,
  agent,
  transport,
  inputRef,
  imeEnterGesture,
  imageAttachments,
  disabled,
  dictation,
  autocomplete,
  notices,
  surface,
  sendDraft
}: {
  scopeKey: string
  draft: string
  agent: string
  transport?: Pick<
    NativeChatStructuredComposerTransport,
    'sessionId' | 'runtime' | 'optionSnapshot'
  >
  inputRef: RefObject<NativeChatComposerInput | null>
  imeEnterGesture: { isComposing: () => boolean }
  imageAttachments: readonly unknown[]
  disabled: boolean
  dictation: { isDictating: boolean }
  autocomplete: { mode: string }
  notices: readonly NativeChatComposerNotice[]
  surface: {
    editSession?: unknown
    launchPrompt?: unknown
    pending?: boolean
    goalMode?: { active?: boolean }
    inputOwnedByCard?: boolean
  }
  sendDraft: (intent?: NativeChatComposerSendIntent) => void
}): {
  control?: NativeChatPromptEnhanceControl
  notices: readonly NativeChatComposerNotice[]
  send: (intent?: NativeChatComposerSendIntent) => void
} {
  const hasAttachments = imageAttachments.length > 0
  const isComposing = imeEnterGesture.isComposing
  const blocked = disabled || dictation.isDictating || autocomplete.mode !== 'none'
  const show =
    !surface.editSession &&
    !surface.launchPrompt &&
    !surface.pending &&
    surface.goalMode?.active !== true &&
    !surface.inputOwnedByCard
  const translate = useTranslate()
  const api = window.api?.nativeChat?.promptEnhancement
  const sessionId = transport?.runtime === 'local' ? transport.sessionId : undefined
  const descriptor = transport?.optionSnapshot?.find((option) => option.category === 'model')
  // Only the selection is a request value: fallbackModel and reportedValue are what the pill
  // shows when a provider substitutes at runtime, and replaying either would ask for a model the
  // chat was never configured with. No selection means the button has nothing to send to.
  const model =
    descriptor?.kind.type === 'select' && descriptor.valueSource !== 'unknown'
      ? descriptor.kind.currentValue
      : undefined
  const hasText = draft.trim() !== ''
  const [state, setState] = useState<EnhancementState | null>(null)
  const requestId = useRef<string | null>(null)
  const cancelRequest = useLatestHandler(() => {
    const id = requestId.current
    requestId.current = null
    if (id) {
      void api?.cancel(id).catch(() => {})
    }
  })
  const cancel = useLatestHandler(() => {
    cancelRequest()
    setState(null)
  })
  const send = useLatestHandler((intent?: NativeChatComposerSendIntent) => {
    cancel()
    sendDraft(intent)
  })

  useLayoutEffect(() => {
    setState(null)
    return cancelRequest
  }, [cancelRequest, scopeKey, show, sessionId, agent, model, hasText])

  const canReplace = useLatestHandler(
    (input: NativeChatComposerInput | null) =>
      !!input?.replacePlainText &&
      !input.disabled &&
      !blocked &&
      !hasAttachments &&
      !isComposing() &&
      input.hasStructuredContent?.() !== true
  )
  const apply = useLatestHandler((text: string) => {
    const input = inputRef.current
    if (!input?.replacePlainText || !canReplace(input)) {
      setState({ kind: 'conflict', text })
      return
    }
    const original = input.value
    if (text === original) {
      setState({ kind: 'unchanged', original })
      return
    }
    input.replacePlainText(text)
    setState({ kind: 'applied', original, text })
  })

  const applied = state?.kind === 'applied' && state.text === draft ? state : null
  const inputError = hasAttachments ? 'unsupported_content' : promptEnhancementInputError(draft)
  const disabledReason =
    !sessionId || !model || !supportsPromptEnhancement(agent) ? 'unconfigured' : inputError
  const activate = useLatestHandler(async () => {
    if (requestId.current) {
      cancel()
      return
    }
    const input = inputRef.current
    if (!input?.replacePlainText || input.disabled || blocked || isComposing()) {
      return
    }
    if (applied && input.value === applied.text && canReplace(input)) {
      input.replacePlainText(applied.original)
      setState(null)
      return
    }
    if (!sessionId || !model || !supportsPromptEnhancement(agent) || !api) {
      return
    }
    const original = input.value
    const error = !canReplace(input) ? 'unsupported_content' : promptEnhancementInputError(original)
    if (error) {
      setState({ kind: 'error', original, code: error })
      return
    }
    const id = createNonSecureContextUuid()
    requestId.current = id
    setState({ kind: 'loading' })
    let result: PromptEnhancementResult
    try {
      result = await api.enhance({ id, text: original, sessionId, agent, model })
    } catch {
      result = { ok: false, code: 'failed' }
    }
    // A newer request, a cancel or a session swap already owns the box.
    if (requestId.current !== id) {
      return
    }
    requestId.current = null
    if (!result.ok) {
      setState(result.code === 'canceled' ? null : { kind: 'error', original, code: result.code })
    } else if (inputRef.current !== input || input.value !== original || !canReplace(input)) {
      setState({ kind: 'conflict', text: result.text })
    } else {
      apply(result.text)
    }
  })

  if (!show || !api || !hasText) {
    return { notices, send }
  }
  const control: NativeChatPromptEnhanceControl = {
    mode: state?.kind === 'loading' ? 'loading' : applied ? 'undo' : 'enhance',
    disabled: state?.kind !== 'loading' && (blocked || (!applied && disabledReason !== null)),
    reason:
      state?.kind !== 'loading' && !applied && disabledReason
        ? promptEnhancementFailureText(disabledReason, translate)
        : undefined,
    activate
  }
  const noticeBase = { key: 'prompt-enhancement', onDismiss: cancel }
  let notice: NativeChatComposerNotice | undefined
  if (state?.kind === 'error' && state.original === draft) {
    notice = {
      ...noticeBase,
      kind: 'error',
      text: promptEnhancementFailureText(state.code, translate)
    }
  } else if (state?.kind === 'unchanged' && state.original === draft) {
    notice = {
      ...noticeBase,
      kind: 'host',
      tone: 'muted',
      text: translate(
        'components.native-chat.composer.promptEnhance.unchanged',
        'The model returned the same draft.'
      )
    }
  } else if (state?.kind === 'conflict') {
    notice = {
      ...noticeBase,
      kind: 'host',
      tone: 'muted',
      text: translate(
        'components.native-chat.composer.promptEnhance.conflict',
        'Your draft changed while enhancing. Apply the enhanced version?'
      ),
      action: {
        label: translate('components.native-chat.composer.promptEnhance.apply', 'Apply'),
        disabled: blocked || hasAttachments,
        onClick: () => apply(state.text)
      }
    }
  }
  return { control, notices: notice ? [...notices, notice] : notices, send }
}

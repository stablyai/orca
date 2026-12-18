import { useLayoutEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { useTranslate } from '@/i18n/use-translate'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { textGenerationErrorText } from '@/lib/text-generation/text-generation-error-copy'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { keybindingMatchesAction } from '../../../../../../shared/keybindings/matching'
import { nativeChatPromptClaimsShortcut } from '../../../../../../shared/keybindings/text-input-shortcut-policy'
import { createNonSecureContextUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import {
  canRewritePrompt,
  promptRewriteRange,
  type PromptRewriteResult
} from '../../../../../../shared/native-chat/input/composer/prompt-rewrite'
import type { NativeChatComposerInput } from './native-chat-composer-input'

type Undo = {
  scope: string
  draft: string
  current: () => boolean
  restore: () => void
}

export function usePromptRewrite(
  inputRef: React.RefObject<NativeChatComposerInput | null>,
  scope: string,
  draft: string,
  blocked: boolean,
  composing: () => boolean
) {
  const t = useTranslate()
  const agent = useAppStoreKey('settings', (settings) => {
    const saved = settings?.nativeChatPromptRewrite?.agentId
    return saved === undefined ? settings?.sourceControlAi?.actions?.promptRewrite?.agentId : saved
  })
  const bindings = useAppStoreKey('keybindings')
  const pending = useRef<string | null>(null)
  const [running, setRunning] = useState(false)
  const [undo, setUndo] = useState<Undo | null>(null)
  const visible = !blocked && !isPairedWebClientWindow() && !!draft.trim()
  const cancel = useLatestHandler(() => {
    const id = pending.current
    if (id) {
      pending.current = null
      setRunning(false)
      void window.api.nativeChat
        .cancelRewrite?.(id)
        .catch((error: unknown) => console.warn('Could not cancel rewrite', error))
    }
  })
  useLayoutEffect(() => cancel, [agent, blocked, cancel, draft, scope])
  if (undo && (undo.scope !== scope || undo.draft !== draft || blocked)) {
    setUndo(null)
  }

  const activate = useLatestHandler(async () => {
    if (pending.current) {
      cancel()
      return
    }
    const input = inputRef.current
    if (!visible || !input || input.disabled || composing() || input.value !== draft) {
      return
    }
    if (undo) {
      if (undo.current() && undo.draft === draft) {
        undo.restore()
      }
      setUndo(null)
      return
    }
    if (!agent) {
      appStoreActions.openSettingsTarget({
        pane: 'chat',
        repoId: null,
        hostScope: { kind: 'local' },
        sectionId: 'prompt-rewrite'
      })
      appStoreActions.openSettingsPage()
      return
    }
    const start = input.selectionStart
    const end = input.selectionEnd
    const { from, to, text: original } = promptRewriteRange(draft, start, end)
    const current = input.capturePlainTextRange?.(from, to)
    if (!current || !canRewritePrompt(original) || draft.trimStart().startsWith('/')) {
      toast.error(
        t(
          'components.native-chat.composer.rewritePlain',
          'Select plain text up to 8,000 characters. Keep commands and chips outside the rewrite.'
        )
      )
      return
    }
    const id = createNonSecureContextUuid()
    pending.current = id
    setRunning(true)
    let result: PromptRewriteResult | undefined
    try {
      result = await window.api.nativeChat.rewritePrompt?.({ id, agent, text: original })
    } catch {
      result = undefined
    }
    if (pending.current !== id) {
      return
    }
    pending.current = null
    setRunning(false)
    if (
      result?.status === 'canceled' ||
      !current() ||
      inputRef.current !== input ||
      input.disabled ||
      composing() ||
      input.value !== draft
    ) {
      return
    }
    if (result?.status !== 'ready') {
      toast.error(
        result?.status === 'failed'
          ? textGenerationErrorText(result)
          : result?.status === 'busy'
            ? t('components.native-chat.composer.rewriteBusy', 'Try enhancing again in a minute.')
            : t(
                'components.native-chat.composer.rewriteFailed',
                'Could not enhance this prompt. Your draft is unchanged.'
              )
      )
      return
    }
    const text = result.text
    if (text === original) {
      toast.info(t('components.native-chat.composer.rewriteSame', 'The agent kept your wording.'))
      return
    }
    const next = from + text.length
    if (
      input.applyTextEdit?.({
        changes: [{ from, to, text }],
        selection: start === end ? { start: next, end: next } : { start, end: end + next - to }
      })
    ) {
      const unchanged = input.capturePlainTextRange?.(from, next)
      if (unchanged) {
        setUndo({
          scope,
          draft: input.value,
          current: () => inputRef.current === input && unchanged(),
          restore: () =>
            input.applyTextEdit?.({
              changes: [{ from, to: next, text: original }],
              selection: { start, end }
            })
        })
      }
    }
  })
  function handleKey(event: React.KeyboardEvent<HTMLDivElement>): boolean {
    if (
      !visible ||
      composing() ||
      !keybindingMatchesAction(
        'chat.rewritePrompt',
        event.nativeEvent,
        getShortcutPlatform(),
        bindings
      ) ||
      nativeChatPromptClaimsShortcut(event.nativeEvent, getShortcutPlatform())
    ) {
      return false
    }
    event.preventDefault()
    event.stopPropagation()
    if (!event.repeat) {
      void activate()
    }
    return true
  }
  const mode = running ? 'cancel' : undo ? 'undo' : agent ? 'rewrite' : 'setup'
  return { mode: visible ? mode : null, activate, handleKey, cancel } as const
}

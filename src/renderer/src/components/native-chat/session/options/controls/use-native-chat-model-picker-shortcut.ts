import { useEffect, useRef, type RefObject } from 'react'
import { keybindingMatchesAction } from '../../../../../../../shared/keybindings/matching'
import { nativeChatPromptClaimsShortcut } from '../../../../../../../shared/keybindings/text-input-shortcut-policy'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { useAppStore } from '@/store'
import { NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE } from '../../../subagents/native-chat-open-subagent'

export function focusSessionOptionPopoverTarget(
  event: Event,
  requestedOptionId: string | null,
  clearRequestedOptionId: () => void
): void {
  const content = event.currentTarget
  clearRequestedOptionId()
  if (!(content instanceof HTMLElement)) {
    return
  }
  if (requestedOptionId) {
    const row = content.querySelector(`[data-option-id="${CSS.escape(requestedOptionId)}"]`)
    const control =
      row?.querySelector<HTMLElement>('[role="slider"]:not([aria-disabled])') ??
      row?.querySelector<HTMLElement>('[aria-checked="true"]:not(:disabled)') ??
      row?.querySelector<HTMLElement>('button:not(:disabled)')
    if (control) {
      event.preventDefault()
      control.focus()
      return
    }
  }
  const search = content.querySelector<HTMLElement>('[cmdk-input]')
  if (search) {
    event.preventDefault()
    search.focus({ preventScroll: true })
  }
}

export function useNativeChatModelPickerShortcut(args: {
  triggerRef: RefObject<HTMLButtonElement | null>
  canOpen: boolean
  open: boolean
  onOpen: () => void
}): void {
  const latestRef = useRef(args)
  latestRef.current = args

  useEffect(() => {
    const platform = getShortcutPlatform()
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.repeat || e.keyCode === 229) {
        return
      }
      const latest = latestRef.current
      if (!latest.canOpen || latest.open) {
        return
      }
      if (
        !keybindingMatchesAction(
          'chat.openModelPicker',
          e,
          platform,
          useAppStore.getState().keybindings
        )
      ) {
        return
      }
      if (nativeChatPromptClaimsShortcut(e, platform, 'chat.openModelPicker', true)) {
        return
      }
      const trigger = latest.triggerRef.current
      if (
        !trigger ||
        !trigger.isConnected ||
        trigger.closest('[hidden], [inert], [aria-hidden="true"]')
      ) {
        return
      }
      const root =
        trigger.closest<HTMLElement>('[data-native-chat-root="true"]') ??
        trigger.closest<HTMLElement>('[data-native-chat-composer-scope]')
      if (!root || !(e.target instanceof Node) || !root.contains(e.target)) {
        return
      }
      if (root.querySelector(`[${NATIVE_CHAT_SUBAGENT_SHEET_ATTRIBUTE}]`)) {
        return
      }
      const composerScope = trigger.closest<HTMLElement>('[data-native-chat-composer-scope]')
      const targetEl = e.target instanceof Element ? e.target : e.target.parentElement
      const targetScope =
        targetEl?.closest<HTMLElement>('[data-native-chat-composer-scope]') ?? null
      if (targetScope && targetScope !== composerScope) {
        return
      }
      const inComposer = Boolean(composerScope && targetScope === composerScope)
      if (
        !inComposer &&
        targetEl?.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]')
      ) {
        return
      }
      e.preventDefault()
      e.stopPropagation()
      latest.onOpen()
    }
    addAppKeyListener('keydown', onKeyDown)
    return () => removeAppKeyListener('keydown', onKeyDown)
  }, [])
}

import { useCallback, useMemo, useLayoutEffect, useRef, type KeyboardEvent } from 'react'
import { useNativeChatViewRef } from '../../pane/ownership/native-chat-view-memory'
import { runSessionOptionSurfaceCall } from '../../session/options/controls/native-chat-session-option-surface-call'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { hasVisibleOverlay } from '@/lib/overlay-interaction/visible-overlay'
import { getEffectiveKeybindingsForAction } from '../../../../../../shared/keybindings/effective'
import { keybindingMatchesInput } from '../../../../../../shared/keybindings/matching'
import {
  textInputOwnsComposition,
  shortcutProducesText
} from '../../../../../../shared/keybindings/text-input-shortcut-policy'
import { useCodexEffortShortcuts } from '../../session/options/controls/use-codex-effort-shortcuts'
import { adjacentComposerModel } from './adjacent-composer-model'
import type { NativeChatHarnessSwitchControl } from '../../session/options/structured/use-native-chat-harness-switch'
import type { SessionOptionsSurface } from '../../../../../../shared/native-chat/input/native-chat-session-options'

export type ComposerModelSurface = SessionOptionsSurface & {
  harness?: NativeChatHarnessSwitchControl | null
}

export function useComposerModelShortcut(surface?: ComposerModelSurface) {
  const overrides = useAppStoreKey('keybindings')
  const platform = getShortcutPlatform()
  const bindings = useMemo(
    () => ({
      up: getEffectiveKeybindingsForAction('chat.increaseReasoningEffort', platform, overrides),
      down: getEffectiveKeybindingsForAction('chat.decreaseReasoningEffort', platform, overrides),
      previous: getEffectiveKeybindingsForAction('chat.previousModel', platform, overrides),
      next: getEffectiveKeybindingsForAction('chat.nextModel', platform, overrides)
    }),
    [platform, overrides]
  )
  const latest = useRef(surface)
  useLayoutEffect(() => {
    latest.current = surface
    return () => {
      latest.current = undefined
    }
  }, [surface])
  const pending = useNativeChatViewRef<AbortController | null>('model-shortcut-pending', null)
  const cancelLookup = useRef<(() => void) | null>(null)
  useLayoutEffect(() => () => cancelLookup.current?.(), [pending])

  const owner = useRef<Element | null>(null)
  const effort = useCodexEffortShortcuts({
    snapshot: surface?.getSnapshot() ?? [],
    enabled: Boolean(surface?.setSessionOption),
    isWorking: false,
    setEffort: async (_, value) => {
      const active = owner.current
      const write = surface?.setSessionOption
      if (
        !active ||
        active.ownerDocument.activeElement !== active ||
        !write ||
        !surface.admits?.('effort', value) ||
        hasVisibleOverlay({ ignoreDismissed: true })
      ) {
        return false
      }
      return runSessionOptionSurfaceCall(
        true,
        () => {},
        async () => ({ accepted: await write('effort', value) })
      )
    }
  })
  return useCallback(
    (event: KeyboardEvent<HTMLElement>, pickerOpen: boolean): boolean => {
      const input = event.nativeEvent
      if (!(
        input.altKey ||
        input.ctrlKey ||
        input.metaKey ||
        (input.shiftKey && input.key === 'Insert')
      )) {
        return false
      }
      const alreadyHandled = event.defaultPrevented
      const matches = (binding: string) => keybindingMatchesInput(binding, input, platform)
      const step = bindings.previous.some(matches) ? -1 : bindings.next.some(matches) ? 1 : 0
      const direction = bindings.up.some(matches) ? 1 : bindings.down.some(matches) ? -1 : 0
      if (!step && !direction) {
        return false
      }
      // A bound Enter must never fall through to send, even when this session cannot switch.
      const reserved = input.key === 'Enter'
      if (reserved) {
        event.preventDefault()
        event.stopPropagation()
      }
      if (
        alreadyHandled ||
        !surface?.setSessionOption ||
        pickerOpen ||
        textInputOwnsComposition(input) ||
        shortcutProducesText(input, platform)
      ) {
        return reserved
      }
      const active = event.currentTarget.ownerDocument.activeElement
      if (
        !active ||
        event.target !== active ||
        !event.currentTarget.contains(active) ||
        hasVisibleOverlay({ ignoreDismissed: true })
      ) {
        return reserved
      }
      if (pending.current || event.repeat || (!direction && effort.busy())) {
        event.preventDefault()
        event.stopPropagation()
        return true
      }
      if (direction) {
        owner.current = active
        if (!effort.step(direction, event.repeat)) {
          return reserved
        }
        event.preventDefault()
        event.stopPropagation()
        return true
      }
      const model = surface.getSnapshot().find((row) => row.id === 'model')
      if (
        !model?.settable ||
        model.action ||
        model.kind.type !== 'select' ||
        model.valueSource === 'unknown'
      ) {
        return reserved
      }
      event.preventDefault()
      event.stopPropagation()
      const identity = surface.sessionIdentity ?? surface.setSessionOption
      const choices = model.kind.choices
      const lookup = new AbortController()
      const finishLookup = () => {
        active.removeEventListener('blur', cancel)
        if (cancelLookup.current === cancel) {
          cancelLookup.current = null
        }
      }
      const cancel = () => {
        finishLookup()
        if (pending.current === lookup) {
          pending.current = null
        }
        lookup.abort()
      }
      // Catalog reads can be withdrawn. A write keeps the tab guarded until it settles.
      cancelLookup.current = cancel
      active.addEventListener('blur', cancel, { once: true })
      runSessionOptionSurfaceCall(
        lookup,
        (request) => {
          // An aborted catalog read may settle after the next lookup or write starts.
          if (request || pending.current === lookup) {
            pending.current = request
          }
        },
        async () => {
          const target = await adjacentComposerModel(
            model,
            step,
            surface.harness,
            lookup.signal
          ).finally(finishLookup)
          const live = latest.current
          const current = live?.getSnapshot().find((row) => row.id === 'model')
          if (
            !target ||
            lookup.signal.aborted ||
            !live?.setSessionOption ||
            (live.sessionIdentity ?? live.setSessionOption) !== identity ||
            !current?.settable ||
            current.action ||
            current.valueSource === 'unknown' ||
            current.kind.type !== 'select' ||
            current.kind.currentValue !== model.kind.currentValue ||
            current.fallbackModel !== model.fallbackModel ||
            current.kind.choices.length !== choices.length ||
            current.kind.choices.some(
              (choice, i) =>
                choice.value !== choices[i]?.value ||
                choice.hidden !== choices[i]?.hidden ||
                choice.legacy !== choices[i]?.legacy
            ) ||
            active.ownerDocument.activeElement !== active ||
            hasVisibleOverlay({ ignoreDismissed: true }) ||
            !live.admits?.('model', target)
          ) {
            return
          }
          await live.setSessionOption('model', target)
        }
      )
      return true
    },
    [bindings, pending, platform, surface, effort]
  )
}

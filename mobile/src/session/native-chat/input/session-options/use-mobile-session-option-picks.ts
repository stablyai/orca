import { useRef } from 'react'
import type {
  SessionOptionDescriptor,
  SessionOptionValue
} from '../../../../../../src/shared/native-chat/input/native-chat-session-options'
import type { MobileNativeChatSessionOptionsController } from './use-mobile-native-chat-session-options'

/** The sheet's first page: every option at a glance. Other pages are a descriptor's id. */
export const SESSION_OPTIONS_HOME = '\u0000options'

/** What a pick in the options sheet does, and where the sheet goes after it. */
export function useMobileSessionOptionPicks({
  controller,
  setTargetOption,
  switchingTarget,
  permission,
  permissionView,
  onNavigate
}: {
  controller: Pick<MobileNativeChatSessionOptionsController, 'setOption' | 'invokeAction'>
  setTargetOption: ((id: string, value: SessionOptionValue) => Promise<boolean>) | undefined
  switchingTarget: boolean
  permission: SessionOptionDescriptor | undefined
  permissionView: boolean
  onNavigate: (page: string | null) => void
}) {
  // The page the composer's effort chip opened; a pick there closes the sheet instead of going home.
  // A ref: a confirmation that lands after Back or Done must see that the user left the page.
  const chipPage = useRef<string | null>(null)
  const closePicker = (): void => onNavigate(null)
  const goHome = (): void => {
    chipPage.current = null
    onNavigate(SESSION_OPTIONS_HOME)
  }
  const afterPick = (descriptor: SessionOptionDescriptor): void =>
    descriptor.id === chipPage.current ? closePicker() : goHome()
  const applyOption = (descriptor: SessionOptionDescriptor, value: SessionOptionValue): void => {
    if (switchingTarget && descriptor !== permission) {
      void setTargetOption?.(descriptor.id, value).then((applied) => {
        if (applied) {
          afterPick(descriptor)
        }
      })
      return
    }
    // A permission report can match a new explicit pick while the saved intent is Own.
    if (
      descriptor !== permission &&
      descriptor.valueSource !== 'unknown' &&
      descriptor.valueSource !== 'default' &&
      descriptor.kind.type === 'select' &&
      (descriptor.fallbackModel ?? descriptor.kind.currentValue) === value
    ) {
      if (descriptor.id === chipPage.current) {
        closePicker()
      }
      return
    }
    // Permission's write may wait behind agent startup, so its own page returns home at once.
    if (descriptor === permission && permissionView) {
      goHome()
    }
    void controller.setOption(descriptor.id, value).then((applied) => {
      if (applied && descriptor !== permission) {
        afterPick(descriptor)
      }
    })
  }
  const invokeAction = (descriptor: SessionOptionDescriptor): void => {
    void controller.invokeAction(descriptor.id).then((invoked) => invoked && closePicker())
  }
  return {
    closePicker,
    goHome,
    applyOption,
    invokeAction,
    openedFromChip: (page: string | null): void => {
      chipPage.current = page
    }
  }
}

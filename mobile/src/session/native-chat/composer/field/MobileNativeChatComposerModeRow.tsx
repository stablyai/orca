import { useEffect, useState, type ReactNode, type RefObject } from 'react'
import { View, type TextInputInstance } from 'react-native'
import Animated from 'react-native-reanimated'
import { useKeyboardPersistingTaps } from '../../../../platform/keyboard/keyboard-persisting-taps'
import {
  MobileNativeChatSessionOptionPickers,
  type MobileNativeChatSessionOptionPickersProps
} from '../../input/session-options/MobileNativeChatSessionOptionPickers'
import { MobileAgentDefaultModelConfirm } from '../../input/session-options/MobileAgentDefaultModelConfirm'
import type { useMobileNativeChatPickerPresentation } from '../../input/session-options/use-mobile-native-chat-picker-presentation'
import { MobileNativeChatComposerPlanChip } from '../commands/MobileNativeChatComposerPlanChip'
import type { MobileNativeChatContext } from '../commands/MobileNativeChatContextUsage'
import { mobileNativeChatComposerStylesSheet as stylesSheet } from './mobile-native-chat-composer-styles'
import { useThemedStyles } from '../../../../theme/themed-styles'

/** The full composer's model pill and mode chips after +, which the idle pill leaves out. */
export function MobileNativeChatComposerModeRow({
  fade,
  roomReplies,
  sessionOptions,
  title,
  context,
  sendInFlight,
  picker: [picker, setPicker],
  focused,
  fieldRef,
  goalChip
}: {
  fade: object | null
  roomReplies: ReactNode
  sessionOptions: MobileNativeChatSessionOptionPickersProps | null | undefined
  title: string | undefined
  context: MobileNativeChatContext
  sendInFlight: boolean
  picker: ReturnType<typeof useMobileNativeChatPickerPresentation>
  focused: boolean
  fieldRef: RefObject<TextInputInstance | null>
  goalChip: ReactNode
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  // A tap on the model pill or a chip keeps the field focused, so the box never folds under the finger.
  const keepsFocus = useKeyboardPersistingTaps('handled')
  // A request the sheet can't show (nothing it lists is settable) never opens it, so nothing would clear it.
  const hasControls =
    sessionOptions?.controller.snapshot.some(
      (entry) => entry.id !== 'interactionMode' && entry.settable
    ) === true || Boolean(sessionOptions?.harnessSwitch?.activeAgent)
  const agentDefaultPrompt = sessionOptions?.controller.agentDefaultPrompt ?? null
  const [sheetUp, setSheetUp] = useState(false)
  if (picker?.page != null && !sheetUp) {
    setSheetUp(true)
  }
  // The question replaces the option sheet; a picker with no page keeps this row mounted under it.
  // Keep the saved refocus request until the confirmation drawer closes.
  useEffect(() => {
    if (!agentDefaultPrompt) {
      return
    }
    setPicker((current) => ({ page: null, refocus: current?.refocus === true }))
  }, [agentDefaultPrompt, setPicker])
  const finishPicker = () => {
    setSheetUp(false)
    if (agentDefaultPrompt) {
      return
    }
    setPicker(null)
  }
  return (
    <Animated.View style={[styles.leadingExtras, fade]}>
      <View ref={keepsFocus} style={styles.leadingExtrasRow}>
        {roomReplies}
        {sessionOptions ? (
          <MobileNativeChatSessionOptionPickers
            {...sessionOptions}
            title={title}
            context={context}
            sendInFlight={sendInFlight}
            presentation={picker}
            // A pick that lands after Done must not reopen the closing sheet.
            onNavigate={(page) =>
              setPicker((current) =>
                page === null && !hasControls
                  ? null
                  : current?.page == null
                    ? current
                    : { ...current, page }
              )
            }
            onDrawerOpen={(page) => setPicker({ page, refocus: focused })}
            onDrawerLeave={() => {
              if (!agentDefaultPrompt && picker?.refocus) {
                fieldRef.current?.focus()
              }
            }}
            onDrawerAfterClose={finishPicker}
          />
        ) : null}
        <MobileAgentDefaultModelConfirm
          prompt={agentDefaultPrompt}
          waiting={sheetUp}
          onAfterClose={() => {
            if (!agentDefaultPrompt && picker?.refocus) {
              fieldRef.current?.focus()
            }
            finishPicker()
          }}
        />
        <MobileNativeChatComposerPlanChip options={sessionOptions} inputRef={fieldRef} />
        {goalChip}
      </View>
    </Animated.View>
  )
}

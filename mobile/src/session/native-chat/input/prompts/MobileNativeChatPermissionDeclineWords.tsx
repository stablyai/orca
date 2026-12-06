import { useRef, useState } from 'react'
import type { TextInputInstance } from 'react-native'
import { ArrowUp } from 'lucide-react-native'
import { useTextInputContentHeight } from '../../../../platform/text-input/text-input-content-height'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { IconButton } from '../../../../ui/components/IconButton'
import { Text } from '../../../../ui/components/Text'
import { cn, TextInput, View } from '../../../../ui/primitives'
import { useUiColors } from '../../../../ui/theme/use-ui-colors'
import { MobileNativeChatPendingDisc } from '../MobileNativeChatPendingDisc'
import { APPROVAL_DECLINE_WORDS_MAX_LENGTH } from '../../../../../../src/shared/agent-session/requests/prompts/agent-session-approval-decline'
import { isPlanApprovalSubject } from '../../../../../../src/shared/agent-session/requests/prompts/agent-session-approval-subject'
import type { MobileChatPermission } from './mobile-native-chat-permission'
import { structuredApprovalOptionId } from './mobile-structured-agent-prompts'

const LINE_MAX_LINES = 4
/** The reply's text line (Paper body 17/22). */
const LINE_HEIGHT = 22

/** The approval card's reply line: with words typed, the choices give way to a note that they go
 *  with the decline, and the line's Send declines with them. */
export function useMobileNativeChatPermissionDeclineWords(
  permission: MobileChatPermission,
  pending: string | null,
  run: (control: string, send: () => Promise<boolean>) => Promise<boolean>,
  onRespond: (send: string, words?: string) => Promise<boolean>
): {
  /** Words are typed: the choices and the card's own cancel step aside. */
  typed: boolean
  hint: React.ReactNode
  line: React.ReactNode
} {
  const t = useMobileTranslation()
  const colors = useUiColors()
  const inputRef = useRef<TextInputInstance>(null)
  const [words, setWords] = useState('')
  const contentHeight = useTextInputContentHeight(inputRef, words)
  const decline = permission.declineWords
  const declineOption = permission.options.find(
    (option) => structuredApprovalOptionId(option.send) === decline?.optionId
  )
  const declineSend = declineOption?.send
  const typed = declineSend !== undefined && words.trim() !== ''
  const plan = isPlanApprovalSubject(permission.subject)
  const sendLabel = plan
    ? t('chat.permission.sendAndKeepPlanning', 'Send and keep planning')
    : t('chat.permission.denyAndSend', 'Deny and send')
  const send = (option: string): void => {
    // Kept on screen while it sends; a refused decline leaves them to retry.
    void run(option, async () => {
      const accepted = await onRespond(option, words)
      if (accepted) {
        setWords('')
      }
      return accepted
    })
  }
  if (declineSend === undefined) {
    return { typed: false, hint: null, line: null }
  }
  const agent = { agent: decline?.agentLabel }
  // The measured height counts the text's own 11 pt insets, which centre one line on the 44 pt Send.
  const maxHeight = LINE_MAX_LINES * LINE_HEIGHT + 22
  return {
    typed,
    hint: typed ? (
      <Text variant="subhead" tone="muted" className="mt-2 pr-4 pl-12">
        {t('chat.permission.declineWordsHint', 'Your note goes with {{option}}', {
          option: declineOption?.label
        })}
      </Text>
    ) : null,
    line: (
      // Across the card's width under a hairline; its text on the choices' text edge (12 + 16).
      <View
        testID="native-chat-approval-reply"
        className="mt-2 min-h-11 flex-row items-end gap-2 border-t-[0.5px] border-separator py-1 pr-2 pl-7"
      >
        <TextInput
          ref={inputRef}
          value={words}
          onChangeText={setWords}
          editable={pending === null}
          maxLength={APPROVAL_DECLINE_WORDS_MAX_LENGTH}
          placeholder={
            plan
              ? t('chat.permission.declineWordsPlan', 'Or tell {{agent}} what to change…', agent)
              : t('chat.permission.declineWords', 'Or tell {{agent}} what to do instead…', agent)
          }
          placeholderTextColor={colors.faintForeground}
          selectionColor={colors.brand}
          multiline
          textAlignVertical="top"
          // No box and no ring of its own: the caret is the focus sign.
          className={cn(
            'min-h-11 min-w-0 flex-1 px-0 py-[11px] text-body outline-none',
            pending !== null ? 'text-faint-foreground' : 'text-foreground'
          )}
          style={[
            { maxHeight },
            contentHeight !== undefined && {
              height: Math.min(maxHeight, Math.max(LINE_HEIGHT + 22, contentHeight))
            }
          ]}
        />
        {typed ? (
          pending === declineSend ? (
            <MobileNativeChatPendingDisc label={sendLabel} variant="filled" />
          ) : (
            <IconButton
              icon={ArrowUp}
              variant="filled"
              accessibilityLabel={sendLabel}
              disabled={pending !== null}
              onPress={() => send(declineSend)}
            />
          )
        ) : null}
      </View>
    )
  }
}

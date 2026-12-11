import { useRef, useState } from 'react'
import { readPromptDeclineWords, savePromptDeclineWords } from './mobile-native-chat-prompt-drafts'
import { StyleSheet, Text, TextInput, View, type TextInputInstance } from 'react-native'
import { ComposerSendButton } from '../../../../components/composer-input/ComposerSendButton'
import {
  COMPOSER_COMPACT_CONTROL_SIZE,
  COMPOSER_LINE_HEIGHT,
  COMPOSER_TEXT_SIZE
} from '../../../../components/composer-input/composer-input-styles'
import { LIST_ROW_PADDING } from '../../../../components/list/ListGroup'
import { useTextInputContentHeight } from '../../../../platform/text-input/text-input-content-height'
import { fitTextInputHeight } from '../../../../platform/text-input/text-input-fit-height'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { spacing, type } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { APPROVAL_DECLINE_WORDS_MAX_LENGTH } from '../../../../../../src/shared/agent-session/requests/prompts/agent-session-approval-decline'
import { isPlanApprovalSubject } from '../../../../../../src/shared/agent-session/requests/prompts/agent-session-approval-subject'
import type { MobileChatPermission } from './mobile-native-chat-permission'
import { structuredApprovalOptionId } from './mobile-structured-agent-prompts'
import { ASK_CARD_PADDING, PROMPT_CARD_TEXT_INSET } from './MobileNativeChatAsk.styles'

const LINE_MAX_LINES = 4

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
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const inputRef = useRef<TextInputInstance>(null)
  // The same identity the card is keyed by, so words survive a remount of one approval.
  const draftKey = JSON.stringify({ ...permission, options: undefined })
  const [words, setWordsState] = useState(() => readPromptDeclineWords(draftKey))
  const setWords = (next: string): void => {
    setWordsState(next)
    savePromptDeclineWords(draftKey, next)
  }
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
  const maxHeight = LINE_MAX_LINES * COMPOSER_LINE_HEIGHT
  return {
    typed,
    hint: typed ? (
      <Text style={styles.hint}>
        {t('chat.permission.declineWordsHint', 'Your note goes with {{option}}', {
          option: declineOption?.label
        })}
      </Text>
    ) : null,
    line: (
      <View testID="native-chat-approval-reply" style={styles.line}>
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
          placeholderTextColor={colors.textSecondary}
          selectionColor={colors.accentBlue}
          multiline
          textAlignVertical="top"
          style={[
            styles.input,
            { maxHeight },
            contentHeight !== undefined &&
              fitTextInputHeight(Math.max(COMPOSER_LINE_HEIGHT, contentHeight), maxHeight),
            pending !== null && styles.disabled
          ]}
        />
        {typed ? (
          <ComposerSendButton
            size="compact"
            canSend={pending === null}
            sending={pending === declineSend}
            label={sendLabel}
            onPress={() => send(declineSend)}
          />
        ) : null}
      </View>
    )
  }
}

const stylesSheet = themedStyleSheet((colors) => ({
  // Across the card's width under a hairline; its text on the choices' text edge.
  line: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: spacing.sm,
    minHeight: 44,
    marginTop: spacing.sm,
    paddingLeft: ASK_CARD_PADDING + LIST_ROW_PADDING,
    paddingRight: spacing.sm,
    paddingVertical: (44 - COMPOSER_COMPACT_CONTROL_SIZE) / 2,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.separator
  },
  // No box and no ring of its own: the caret is the focus sign.
  input: {
    flex: 1,
    minWidth: 0,
    minHeight: COMPOSER_COMPACT_CONTROL_SIZE,
    paddingVertical: (COMPOSER_COMPACT_CONTROL_SIZE - COMPOSER_LINE_HEIGHT) / 2,
    paddingHorizontal: 0,
    fontSize: COMPOSER_TEXT_SIZE,
    lineHeight: COMPOSER_LINE_HEIGHT,
    color: colors.textPrimary,
    // Solid at zero width: the browser's `auto` focus ring ignores the width.
    outlineStyle: 'solid',
    outlineWidth: 0
  },
  disabled: { opacity: 0.5 },
  hint: {
    ...type.rowSubtitle,
    color: colors.textSecondary,
    marginTop: spacing.sm,
    paddingLeft: PROMPT_CARD_TEXT_INSET,
    paddingRight: LIST_ROW_PADDING
  }
}))

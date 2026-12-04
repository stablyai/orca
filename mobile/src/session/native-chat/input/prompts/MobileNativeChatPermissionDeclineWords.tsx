import { useState } from 'react'
import { MessageBox } from '../../../../components/composer-input/MessageBox'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { spacing } from '../../../../theme/mobile-theme'
import { APPROVAL_DECLINE_WORDS_MAX_LENGTH } from '../../../../../../src/shared/agent-session/requests/prompts/agent-session-approval-decline'
import { isPlanApprovalSubject } from '../../../../../../src/shared/agent-session/requests/prompts/agent-session-approval-subject'
import type { MobileChatPermission } from './mobile-native-chat-permission'
import { structuredApprovalOptionId } from './mobile-structured-agent-prompts'

/** The approval card's reply field: with words typed, the decline reads as sending them and sends them. */
export function useMobileNativeChatPermissionDeclineWords(
  permission: MobileChatPermission,
  pending: string | null,
  run: (control: string, send: () => Promise<boolean>) => Promise<boolean>,
  onRespond: (send: string, words?: string) => Promise<boolean>
): {
  sends: (send: string) => boolean
  sendLabel: string
  send: (send: string) => void
  field: React.ReactNode
} {
  const t = useMobileTranslation()
  const [words, setWords] = useState('')
  const decline = permission.declineWords
  const declineSend = permission.options.find(
    (option) => structuredApprovalOptionId(option.send) === decline?.optionId
  )?.send
  const typed = declineSend !== undefined && words.trim() !== ''
  const plan = isPlanApprovalSubject(permission.subject)
  const sendLabel = plan
    ? t('chat.permission.sendAndKeepPlanning', 'Send and keep planning')
    : t('chat.permission.denyAndSend', 'Deny and send')
  const send = (option: string): void => {
    void run(option, async () => {
      setWords('')
      const accepted = await onRespond(option, words)
      if (!accepted) {
        setWords((current) => current || words)
      }
      return accepted
    })
  }
  const agent = { agent: decline?.agentLabel }
  return {
    sends: (option) => typed && option === declineSend,
    sendLabel,
    send,
    field: declineSend ? (
      <MessageBox
        style={{ marginTop: spacing.sm }}
        value={words}
        onChangeText={setWords}
        editable={pending === null}
        maxLength={APPROVAL_DECLINE_WORDS_MAX_LENGTH}
        placeholder={
          plan
            ? t('chat.permission.declineWordsPlan', 'Or tell {{agent}} what to change', agent)
            : t('chat.permission.declineWords', 'Or tell {{agent}} what to do instead', agent)
        }
        multiline
        inline
        lines={{ min: 1, max: 4 }}
        canSend={typed && pending === null}
        sending={pending === declineSend}
        onSend={() => send(declineSend)}
        sendAccessibilityLabel={sendLabel}
      />
    ) : null
  }
}

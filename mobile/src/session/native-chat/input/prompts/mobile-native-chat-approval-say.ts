import { NATIVE_CHAT_APPROVAL_COPY as COPY } from '#shared/native-chat/input/native-chat-interactive-prompt'
import type { NativeChatApprovalJournalSay } from '#shared/native-chat/input/approvals/native-chat-approval-journal-copy'
import type { Translate } from '../../../../i18n/mobile-i18n'

/** The phone's words for the approval copy Orca writes into a chat's journal. */
export function mobileNativeChatApprovalSay(t: Translate): NativeChatApprovalJournalSay {
  return (id, values) => {
    switch (id) {
      case 'title':
        return t('chat.approval.title', COPY.title, values)
      case 'allow':
        return t('chat.approval.allow', COPY.allow)
      case 'deny':
        return t('chat.approval.deny', COPY.deny)
      case 'allowForSession':
        return t('chat.approval.allowForSession', COPY.allowForSession)
      case 'stop':
        return t('chat.approval.stop', COPY.stop)
      case 'yes':
        return t('chat.approval.yes', COPY.yes)
      case 'no':
        return t('chat.approval.no', COPY.no)
      case 'approvePlan':
        return t('chat.approval.approvePlan', COPY.approvePlan)
      case 'keepPlanning':
        return t('chat.approval.keepPlanning', COPY.keepPlanning)
      case 'planReviewTitle':
        return t('chat.approval.planReviewTitle', COPY.planReviewTitle)
      case 'applyFileChangesTitle':
        return t('chat.approval.applyFileChangesTitle', COPY.applyFileChangesTitle)
      case 'writeAccess':
        return t('chat.approval.writeAccess', COPY.writeAccess, values)
      case 'runCommandTitle':
        return t('chat.approval.runCommandTitle', COPY.runCommandTitle)
      case 'writeStdinTitle':
        return t('chat.approval.writeStdinTitle', COPY.writeStdinTitle)
      case 'writeStdinWhitespace':
        return t('chat.approval.writeStdinWhitespace', COPY.writeStdinWhitespace, values)
      case 'approveActionTitle':
        return t('chat.approval.approveActionTitle', COPY.approveActionTitle)
      case 'allowToolCallTitle':
        return t('chat.approval.allowToolCallTitle', COPY.allowToolCallTitle)
    }
  }
}

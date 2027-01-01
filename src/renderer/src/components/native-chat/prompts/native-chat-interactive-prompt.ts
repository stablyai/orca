// @protected-copy: agent Allow/Deny approval prompt.
import { translate } from '@/i18n/i18n'
import {
  NATIVE_CHAT_APPROVAL_COPY as COPY,
  type NativeChatApprovalSay
} from '../../../../../shared/native-chat/input/native-chat-interactive-prompt'
import { approvalJournalTitle } from '../../../../../shared/native-chat/input/approvals/native-chat-approval-journal-copy'

const PIECES: Record<keyof typeof COPY, (values?: { value0: string }) => string> = {
  title: (values) => translate('components.native-chat.approval.title', COPY.title, values),
  allow: () => translate('components.native-chat.approval.allow', COPY.allow),
  deny: () => translate('components.native-chat.approval.deny', COPY.deny),
  allowForSession: () =>
    translate('components.native-chat.approval.allowForSession', COPY.allowForSession),
  stop: () => translate('components.native-chat.approval.stop', COPY.stop),
  yes: () => translate('components.native-chat.approval.yes', COPY.yes),
  no: () => translate('components.native-chat.approval.no', COPY.no),
  approvePlan: () => translate('components.native-chat.approval.plan.approve', COPY.approvePlan),
  keepPlanning: () =>
    translate('components.native-chat.approval.plan.keepPlanning', COPY.keepPlanning),
  applyFileChangesTitle: () =>
    translate('components.native-chat.approval.applyFileChanges.title', COPY.applyFileChangesTitle),
  writeAccess: (values) =>
    translate(
      'components.native-chat.approval.applyFileChanges.writeAccess',
      COPY.writeAccess,
      values
    ),
  runCommandTitle: () =>
    translate('components.native-chat.approval.runCommandTitle', COPY.runCommandTitle),
  writeStdinTitle: () =>
    translate('components.native-chat.approval.writeStdinTitle', COPY.writeStdinTitle),
  writeStdinWhitespace: (values) =>
    translate(
      'components.native-chat.approval.writeStdinWhitespace',
      COPY.writeStdinWhitespace,
      values
    ),
  approveActionTitle: () =>
    translate('components.native-chat.approval.approveActionTitle', COPY.approveActionTitle),
  allowToolCallTitle: () =>
    translate('components.native-chat.approval.allowToolCallTitle', COPY.allowToolCallTitle),
  planReviewTitle: () =>
    translate('components.native-chat.approval.plan.reviewTitle', COPY.planReviewTitle),
  planRefineHint: () =>
    translate('components.native-chat.approval.plan.refineHint', COPY.planRefineHint),
  folderTrustTitle: () =>
    translate('components.native-chat.approval.folderTrust.title', COPY.folderTrustTitle),
  folderTrustHint: () =>
    translate('components.native-chat.approval.folderTrust.hint', COPY.folderTrustHint),
  trustFolder: () =>
    translate('components.native-chat.approval.folderTrust.trust', COPY.trustFolder),
  exit: () => translate('components.native-chat.approval.folderTrust.exit', COPY.exit),
  startupMenuTitle: (values) =>
    translate('components.native-chat.approval.startupMenu.title', COPY.startupMenuTitle, values)
}

export const sayNativeChatApprovalTranslated: NativeChatApprovalSay = (id, values) =>
  PIECES[id](values)

/** A journal approval's title in the UI language: Orca's own title translated, an agent's as sent. */
export const approvalJournalTitleTranslated = (body: Parameters<typeof approvalJournalTitle>[0]) =>
  approvalJournalTitle(body, sayNativeChatApprovalTranslated)

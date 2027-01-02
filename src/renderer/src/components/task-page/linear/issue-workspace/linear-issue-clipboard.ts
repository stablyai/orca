import {
  issueCopiedMessage,
  issueCopyFailedMessage,
  type IssueCopyTarget
} from '../../../clipboard/issue-copy-target-messages'
import { copyClipboardText } from '../../../../lib/clipboard/copy-clipboard-text'

export async function copyLinearIssueText(text: string, target: IssueCopyTarget): Promise<void> {
  await copyClipboardText({
    text,
    failureMessage: issueCopyFailedMessage(target),
    successMessage: issueCopiedMessage(target)
  })
}

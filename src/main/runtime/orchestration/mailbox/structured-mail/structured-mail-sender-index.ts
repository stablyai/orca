import type { OrchestrationMailMessage } from '../../../../../shared/agent-session/journal/agent-session-message-source'
import type { MailSourceMessage } from './structured-mail-sender-evidence'

/** Each message's sender by batch position, only where an address alone can't tell its senders apart. */
export function sharedAddressSenderIndexes(
  groups: readonly (readonly { message: MailSourceMessage; batchIndex: number }[])[]
): Map<number, Pick<OrchestrationMailMessage, 'senderIndex'>> {
  const sendersPerAddress = new Map<string, number>()
  for (const [first] of groups) {
    const address = first!.message.from_handle
    sendersPerAddress.set(address, (sendersPerAddress.get(address) ?? 0) + 1)
  }
  const indexes = new Map<number, Pick<OrchestrationMailMessage, 'senderIndex'>>()
  for (const [senderIndex, group] of groups.entries()) {
    if (sendersPerAddress.get(group[0]!.message.from_handle)! > 1) {
      for (const { batchIndex } of group) {
        indexes.set(batchIndex, { senderIndex })
      }
    }
  }
  return indexes
}

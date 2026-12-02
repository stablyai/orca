export type RestoredMailDeliveryOptions = { runningAgentOnly?: boolean }

/** Preserves the restored pass admission mode when its burst timer redrives it. */
export function redriveRestoredMail(
  deliver: (
    mailboxHandle: string,
    reservedTypes?: ReadonlySet<string>,
    onSettled?: () => void,
    options?: RestoredMailDeliveryOptions
  ) => boolean,
  mailboxHandle: string,
  runningAgentOnly: boolean
): void {
  deliver(mailboxHandle, undefined, undefined, { runningAgentOnly })
}

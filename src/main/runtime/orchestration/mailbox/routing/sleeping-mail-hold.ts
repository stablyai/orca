import { TUI_AGENT_DISPLAY_NAMES } from '#shared/agent-launch/catalog/tui-agent-display-names'
import type { MailboxDeliveryHold } from '../delivery-hold/mailbox-delivery-hold'
import type { MailWakeLaunches } from './mail-wake-launches'
import { mailWakeObligation, type SleptMailRecord } from './mail-wake-obligation'
import type { SleepingMail } from './sleeping-mail'

/** Why a mailbox's mail waits on a sleeping agent, or null when it does not. */
export async function readSleepingMailHold(
  mailbox: string,
  mail: SleepingMail,
  launches: MailWakeLaunches,
  workspaceNameOf: (record: SleptMailRecord) => string | undefined
): Promise<MailboxDeliveryHold | null> {
  mail.watch()
  if (!mail.owesAny()) {
    return null
  }
  const record = mail.wake.batch(mailbox)?.record
  if (!record || !mailWakeObligation(record)) {
    return null
  }
  const reading = launches.readForeground(record)
  const foreground = reading ? await reading : 'unknown'
  const current = launches.isRunning(record) && mail.record(record.paneKey) === record
  const ended = launches.ended(record)
  const liveShell = current && ended && foreground === 'shell'
  const failed = mail.wake.failedToWake(record)
  const waking = mailWakeObligation(record) === 'automatic' && !failed
  const resuming = current && !ended && foreground === 'agent'
  return {
    kind: 'asleep',
    waking,
    resuming,
    agentName: TUI_AGENT_DISPLAY_NAMES[record.agent],
    openTab: record.restoreOnTabOpenOnly === true,
    failed,
    liveShell,
    // Only the open-it-yourself wording names the workspace, and not when it says "its tab".
    workspaceName:
      waking || resuming || liveShell || (!failed && record.restoreOnTabOpenOnly === true)
        ? undefined
        : workspaceNameOf(record)
  }
}

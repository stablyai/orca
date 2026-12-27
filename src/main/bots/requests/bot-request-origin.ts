// What started a bot request that no bot or chat vouches for: an event, or a command that named itself.
import type { AutomationTriggeredBy } from '../../../shared/bots/access/bot-acts-for'
import { quotePosixDoubleQuotedUnlessPlain } from '../../../shared/shell/launch/shell-argument-quoting'
import { localOrchestrationCliCommand } from '../../runtime/orchestration/workers/launch/orchestration-cli-command'
import { AUTOMATION_EVENT_SOURCE_NAMES } from '../../automations/automation-event-prompt'

/** 'Slack message from "Carol" in "#orca"', from the host's record of the event; names are quoted
 *  so one never reads as the view's own words. */
export function botRequestOriginLabel(origin: AutomationTriggeredBy): string {
  const names: Partial<Record<string, string>> = AUTOMATION_EVENT_SOURCE_NAMES
  const source = names[origin.source] ?? origin.source
  return [
    `${source} ${origin.event?.replaceAll('_', ' ') ?? 'event'}`,
    ...(origin.actor ? [`from ${JSON.stringify(origin.actor)}`] : []),
    ...(origin.place ? [`in ${JSON.stringify(origin.place)}`] : [])
  ].join(' ')
}

export type BotRequestCommandOrigin = {
  /** Sent by a local command with no Orca session, under a name it gave itself. */
  fromLocalCommand?: true
  /** The name a program with no Orca session asked under: its answers wait there for it to read. */
  answersKeptFor?: string
}

/** Where such a program reads its answers; null for a sender Orca delivers them to. */
export function keptAnswersNext({ answersKeptFor }: BotRequestCommandOrigin): string | null {
  return answersKeptFor
    ? `Its answers don't wake you: Orca keeps them under your name for at least 24 hours, so read them with \`${localOrchestrationCliCommand()} orchestration inbox --terminal ${quotePosixDoubleQuotedUnlessPlain(answersKeptFor)} --full --json\` (add the --environment or --pairing-code you sent with, if any).`
    : null
}

export function commandOriginLine(record: BotRequestCommandOrigin): Record<string, string> {
  return record.fromLocalCommand
    ? {
        sentBy:
          'A local command or process without an identified Orca session supplied its own sender name. Orca cannot verify who typed it; it may be automated.'
      }
    : {}
}

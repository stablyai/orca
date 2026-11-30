// trigger-options' last line: what a run gets, and where it answers for the sources listed.
import {
  isConnectorSource,
  type AutomationEventSource
} from '../../shared/automation-event-triggers'

export function triggerRunNote(sources: readonly AutomationEventSource[]): string {
  return [
    'A run gets your prompt, then the event: its source, kind and time; for Slack, the channel id and message ts (and thread ts in a thread); then, quoted, who did it, where, a link and the text.',
    ...(sources.some(isConnectorSource)
      ? [
          "With --results-to thread (the default for a run started only by Slack, GitHub or Linear events), the run answers in the event's thread: `orca bot reply` posts there, and so does its final message."
        ]
      : []),
    ...(sources.includes('teams')
      ? ["Teams rules don't take --results-to thread: a Teams run answers with `orca teams post`."]
      : []),
    ...(sources.includes('feishu')
      ? ['Feishu rules can send results to Chat or a configured destination.']
      : []),
    "`orca skills get orca-cli --reference automations` has each source's fields."
  ].join(' ')
}

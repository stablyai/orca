// What a chat says when Orca itself, not the agent, ended the agent's work.
import { joinSentences } from '../../text/sentence-joining'
import { agent } from './agent-session-attachment-failure-words'
import type { Sentence } from './agent-session-failure-words'

export const HOST_STOP_SENTENCES = {
  hostFault: ({ agentName, retryControl }, _fact, _surface, say) =>
    (agentName ? `${agentName}: ` : '') + say(retryControl ? 'hostFault' : 'hostFaultTryAgain'),
  hostDiskFull: (context, _fact, _surface, say) =>
    joinSentences([say('hostDiskFull', agent(say, context)), say('freeDiskSpace')]),
  hostStopped: (context, _fact, _surface, say) => say('hostStopped', agent(say, context))
} satisfies Record<string, Sentence>

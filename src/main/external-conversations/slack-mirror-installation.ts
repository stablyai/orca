import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { SlackMirror, type SlackMirrorDeps } from './slack-mirror'

type SlackMirrorStore = SlackMirrorDeps['store'] & {
  flushPendingOrThrowAsync?: RuntimeStore['flushPendingOrThrowAsync']
}

export function createSlackMirror(
  store: SlackMirrorStore,
  deps: Omit<SlackMirrorDeps, 'store' | 'readMessage' | 'readmittedIds' | 'flush'>
): SlackMirror {
  const journal = (sessionId: string) => getStructuredAgentSessionHost()?.journalReads(sessionId)
  return new SlackMirror({
    ...deps,
    store,
    readMessage: async (sessionId, clientMessageId) => {
      // The old submission can leave the transcript while still owning the Slack post.
      const reads = await journal(sessionId)
      return (await reads?.submissionBody(clientMessageId)) ?? null
    },
    readmittedIds: async (sessionId, clientMessageIds) => {
      const reads = await journal(sessionId)
      return (await reads?.input({ kind: 'readmitted-ids', clientMessageIds }))?.admissions ?? []
    },
    flush: async () =>
      store.flushPendingOrThrowAsync?.({ drainToStableGeneration: false, trackedOnly: true })
  })
}

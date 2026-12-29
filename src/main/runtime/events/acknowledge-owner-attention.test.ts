// Rule 6 of teammate-rules.ts: a teammate's read never writes the owner's notification attention.
import { expect, it } from 'vitest'
import { OrcaRuntimeService } from '../orca-runtime'
import type { RpcCallerScope } from '../rpc/callers/rpc-caller-scope'

const SCOPE = {
  executionHostId: 'local',
  wslDistro: null,
  workspaceId: 'folder',
  workspaceKind: 'folder'
} as const
const CURSOR = { epoch: 'journal', sequence: 1 }

/** What reaches clients and phones after `reader` read the chat that a phone alert is about. */
function afterReadBy(reader: RpcCallerScope | undefined) {
  const { events } = new OrcaRuntimeService().parts
  const heard: string[] = []
  events.clientEvents.on((event) => heard.push(event.type))
  events.mobileNotifications.onDispatched((event) => heard.push(event.type))
  events.acknowledgeOwnerAttention(
    { reads: [{ scope: SCOPE, sessionId: 'chat', observedCursor: CURSOR }] },
    reader
  )
  events.mobileNotifications.dispatch({
    type: 'notification',
    source: 'agent-task-complete',
    title: 'Done',
    body: '',
    structuredOrigin: {
      scope: SCOPE,
      sessionId: 'chat',
      journalCursor: CURSOR,
      cause: { kind: 'prompt', promptId: 'prompt' }
    }
  })
  return heard
}

it("counts the owner's read and ignores a teammate's", () => {
  expect(afterReadBy(undefined)).toEqual(['notificationAttentionAcknowledged'])
  expect(afterReadBy({ kind: 'bot-share', botId: 'bot-1', accountId: 'carol' })).toEqual([
    'notification'
  ])
})

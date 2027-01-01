import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'

/** Restores the confirmed running model after a deferred send's definitive GJC -32602 rejection. */
export async function restoreRejectedGjcSendModel(
  store: Pick<AgentSessionRecordStore, 'getRecord' | 'updateRecord'>,
  input: { sessionId: string; fence: number; rejected: string; previous: string; now: () => number }
): Promise<boolean> {
  const superseded = new Error('the saved model or lease changed')
  let restored = false
  try {
    await store.updateRecord(
      input.sessionId,
      {
        kind: 'pick-option',
        args: {
          sessionId: input.sessionId,
          fence: input.fence,
          key: 'model',
          value: input.previous,
          models: undefined,
          now: input.now()
        }
      },
      () => {
        const record = store.getRecord(input.sessionId)
        if (
          record?.options?.model !== input.rejected ||
          record.lease.runtimeFence !== input.fence ||
          record.lease.claimStatus !== 'live'
        ) {
          throw superseded
        }
      }
    )
    restored = true
  } catch (error) {
    if (error !== superseded) {
      throw error
    }
  }
  return restored
}

import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type * as StructuredSessionLineage from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import {
  conversationRecordReader,
  type AgentSessionRecordReader
} from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import {
  managedQwenAccountHomes,
  resolveManagedQwenAccountHomes
} from './qwen-managed-account-homes'

const readProjected = vi.fn<() => AgentSessionRecordReader | null>()
const awaitOpen = vi.fn<
  () => Promise<{
    listConversations: () => AgentSessionConversationView[]
    getConversation: () => null
    getVisibleSessionTabIndex: () => { present: false; sessionIds: [] }
  } | null>
>()

vi.mock(
  '../runtime/orchestration/addressing/session-lineage/structured-session-lineage',
  async () => {
    const actual = await vi.importActual<typeof StructuredSessionLineage>(
      '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
    )
    return {
      ...actual,
      readProjectedAgentSessionRecordStore: () => readProjected()
    }
  }
)

vi.mock('../runtime/agent-session/records/agent-session-record-store-slot', () => ({
  awaitOpenedAgentSessionRecordStoreIfStarting: () => awaitOpen()
}))

function qwenRecord(path: string): AgentSessionConversationView {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: managed homes only read provider and accountHome.
  return {
    provider: 'qwen-code',
    accountHome: { variable: 'QWEN_HOME', path }
  } as AgentSessionConversationView
}

describe('managedQwenAccountHomes', () => {
  beforeEach(() => {
    readProjected.mockReset()
    awaitOpen.mockReset()
  })

  it('reads managed QWEN_HOME roots from a projected record store', () => {
    readProjected.mockReturnValue(
      conversationRecordReader({
        getConversation: () => null,
        listConversations: () => [qwenRecord('/orca/qwen-a'), qwenRecord('/orca/qwen-b')],
        getVisibleSessionTabIndex: () => ({ present: false, sessionIds: [] })
      })
    )
    expect(managedQwenAccountHomes()).toEqual(['/orca/qwen-a', '/orca/qwen-b'])
  })

  it('waits for startup open before returning managed homes', async () => {
    readProjected.mockReturnValue(null)
    awaitOpen.mockResolvedValue({
      listConversations: () => [qwenRecord('/orca/qwen-deferred')],
      getConversation: () => null,
      getVisibleSessionTabIndex: () => ({ present: false, sessionIds: [] })
    })
    await expect(resolveManagedQwenAccountHomes()).resolves.toEqual(['/orca/qwen-deferred'])
  })
})

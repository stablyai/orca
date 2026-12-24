import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import {
  captureThreadAdmission,
  verifyThreadAdmission
} from '../../../runtime/agent-session/launch/thread-directory-generation'
import { assertThreadDirectory } from '../../../runtime/agent-session/launch/thread-directory'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { SqlAgentSessionJournal } from '../../agent-session-journal/journal-sql-store'
import { QUEUED_MESSAGE_PAUSED_SEND_FAILED } from '../../../../shared/agent-session/requests/agent-session-queued-message-wire'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import { rejectUnreadyInput } from './structured-agent-session-input-readiness'
import type { StructuredAgentSessionHostSession } from '../host/structured-agent-session-host-types'

// 目录变化时把等待中的卡片持久暂停。写入失败必须先退出 journal 的写队列才可再次落库。
export function threadQueueDirectory(
  journal: SqlAgentSessionJournal,
  read: () => AgentSessionRecord | null | undefined,
  resolve?: (id: string) => Promise<string>
) {
  const admission = captureThreadAdmission(read())
  let changed = false
  const validate = async () => {
    const record = read()
    try {
      if (admission) {
        verifyThreadAdmission(admission, record)
      }
      await assertThreadDirectory(record, resolve)
      if (admission) {
        verifyThreadAdmission(admission, read())
      }
    } catch (error) {
      changed = !!admission
      throw error
    }
  }
  const pause = async (error: unknown) => {
    if (
      admission &&
      (changed ||
        Atomics.load(admission.generation, 0) !== 0 ||
        (error instanceof Error && error.message.includes('thread_directory_changed')))
    ) {
      const messageIds = (await journal.queuedMessages.list())
        .filter((card) => card.state === 'waiting' && !card.holdReason)
        .map((card) => card.messageId)
      if (messageIds.length) {
        await journal.queuedMessages.hold({ messageIds, reason: QUEUED_MESSAGE_PAUSED_SEND_FAILED })
      }
    }
  }
  return { admission, validate, pause }
}

// 认领后发现漂移时终止本次投递，恢复目录不会自动重发。
export async function rejectChangedDirectory(
  session: StructuredAgentSessionHostSession,
  id: string,
  fence: number
) {
  await rejectUnreadyInput(session, id, fence, {
    state: 'rejected',
    ...agentSessionFailureWords(
      agentSessionFailureFact('notDelivered', { neverReachedAgent: true }),
      { surface: 'rejection' }
    )
  })
}

// 手动发送和批发都在准备前检查一次，写入队列前再核对。
export async function prepareQueueDirectory(
  deps: StructuredAgentSessionMutationContext['deps'],
  sessionId: string,
  journal: SqlAgentSessionJournal
) {
  const directory = threadQueueDirectory(
    journal,
    () => deps.store.getRecord(sessionId),
    deps.resolveWorkspacePath
  )
  try {
    await directory.validate()
  } catch (error) {
    await directory.pause(error)
    throw error
  }
  return directory
}

import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { ThreadDirectory } from '../../../../shared/agent-session/lifecycle/thread-location'
import { isDeepStrictEqual } from 'node:util'

export type ThreadAdmission = {
  workspaceId: string
  directory: ThreadDirectory
  generation: Int32Array
}
const generations = new Map<string, Int32Array>()

// 代次对象只交给本地写线程，不能序列化进日志或接口响应。
export function captureThreadAdmission(
  record?: AgentSessionRecord | null
): ThreadAdmission | undefined {
  if (!record?.threadDirectory) {
    return
  }
  const { workspaceId } = record.location
  const generation = generations.get(workspaceId) ?? new Int32Array(new SharedArrayBuffer(4))
  generations.set(workspaceId, generation)
  return { workspaceId, generation, directory: record.threadDirectory }
}

// 即使路径先变更再改回，旧的准入也必须撤销。
export function invalidateThreadDirectory(workspaceId: string) {
  const generation = generations.get(workspaceId)
  if (generation) {
    Atomics.store(generation, 0, 1)
    generations.delete(workspaceId)
  }
}

// 只允许 SQL 中的同一工作区、目录身份和仍然有效的代次提交。
export function verifyThreadAdmission(
  admission: ThreadAdmission,
  record: AgentSessionRecord | null | undefined
) {
  if (
    record?.location.workspaceId !== admission.workspaceId ||
    !isDeepStrictEqual(record.threadDirectory, admission.directory) ||
    Atomics.load(admission.generation, 0) !== 0
  ) {
    throw new Error('thread_directory_changed')
  }
}

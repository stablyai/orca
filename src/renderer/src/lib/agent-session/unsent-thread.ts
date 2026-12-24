import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { structuredAgentSessionHostSupports } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-support'
import { UNSENT_THREAD_CAPABILITY } from '../../../../shared/agent-session/lifecycle/operations/agent-session-create-capabilities'
import type {
  UnsentThreadRequest,
  UnsentThreadResult
} from '../../../../shared/rpc-contract/structured-agent-session/unsent-thread-params'
import { createOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'

const local = { kind: 'local' } as const
const launches = new Map<string, string>()
// 只有明确支持该协议的本地宿主才能接受切换。
export async function unsentThread(params: UnsentThreadRequest): Promise<UnsentThreadResult> {
  if (
    isWebClientLocation() ||
    !(await structuredAgentSessionHostSupports(local, UNSENT_THREAD_CAPABILITY))
  ) {
    return { eligible: false }
  }
  return callRuntimeRpc<UnsentThreadResult>(local, 'agentSession.unsentThread', params)
}
// 将一次新建意图绑定到预分配的会话，失败时仍走普通新建。
export async function beginNewThread(requestId: string, workspaceId: string) {
  const sessionId = createOrcaSessionId(createNonSecureContextUuid)
  const result = await unsentThread({ action: 'begin', sessionId, workspaceId }).catch(() => null)
  if (result?.eligible) {
    launches.set(requestId, sessionId)
    setTimeout(() => launches.delete(requestId), 60000)
  }
}
// 只允许同一启动请求使用预分配的会话。
export function takeNewThreadSession(requestId: string) {
  const id = launches.get(requestId)
  launches.delete(requestId)
  return id
}

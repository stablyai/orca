import { z } from 'zod'
import { usageLimitResetsAt } from '../../../shared/agent-session/failures/agent-session-usage-limit'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { AcpAgentError } from '../transport/acp-errors'
import type { AcpDialect } from './acp-dialect'

const errorData = lazyZodSchema(() =>
  z.object({
    code: z.string(),
    sessionId: z.string().optional(),
    permanent: z.boolean().optional(),
    retryAfterMs: z.number().nonnegative().optional().catch(undefined),
    resetsAt: z.number().positive().optional().catch(undefined)
  })
)

function authenticationRequired(error: AcpAgentError): boolean {
  return (
    error.code === -32000 ||
    errorData.safeParse(error.data).data?.code === 'authentication_required'
  )
}

function sessionError(error: AcpAgentError, sessionId: string) {
  const { data } = errorData.safeParse(error.data)
  return error.code === -32002 && (!data?.sessionId || data.sessionId === sessionId)
    ? data?.code
    : undefined
}

export const AREAL_ACP_DIALECT: AcpDialect = {
  clientCapabilities: { elicitation: { form: {} } },
  diffNullOldTextIsNewFile: true,
  structuredPlanTasks: true,
  authenticationRequired,
  sessionLost: (error, id) => sessionError(error, id) === 'session_not_found',
  sessionInOtherFolder: (error, id) => sessionError(error, id) === 'session_in_other_folder',
  reopenRefusedKeepSession(error) {
    const { data } = errorData.safeParse(error.data)
    return (
      error.code === -32600 ||
      data?.code === 'session_busy' ||
      (error.code === -32002 && data?.code === 'session_in_other_folder')
    )
  },
  promptFailure(error, at) {
    if (authenticationRequired(error)) {
      return { stopReason: 'error', notSignedIn: true }
    }
    const { data } = errorData.safeParse(error.data)
    if (data?.code === 'insufficient_quota' || data?.permanent) {
      return { stopReason: 'error', providerFailure: true }
    }
    if (data?.code !== 'rate_limit_exceeded' || data.permanent !== false) {
      return undefined
    }
    const resetsAt = usageLimitResetsAt(
      data.resetsAt ?? (data.retryAfterMs === undefined ? undefined : at + data.retryAfterMs),
      at
    )
    return { stopReason: 'rate_limit', ...(resetsAt && { usageLimit: { resetsAt } }) }
  }
}

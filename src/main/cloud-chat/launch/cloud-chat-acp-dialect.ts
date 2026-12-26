import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { AcpAgentError } from '../../acp/transport/acp-errors'
import type { AcpDialect } from '../../acp/acp-dialects/acp-dialect'
import {
  CLOUD_CHAT_BUSY_ERROR_NAME,
  CLOUD_CHAT_USAGE_LIMIT_ERROR_NAME
} from '../bridge/cloud-chat-error-names'

const errorDataSchema = lazyZodSchema(() => z.looseObject({ errorName: z.string() }))

function errorName(error: AcpAgentError): string | undefined {
  const data = errorDataSchema.safeParse(error.data)
  return data.success ? data.data.errorName : undefined
}

export const CLOUD_CHAT_ACP_DIALECT: AcpDialect = {
  // An earlier turn can outlive the process that started it; the cloud takes one at a time.
  promptBusy: (error) => errorName(error) === CLOUD_CHAT_BUSY_ERROR_NAME,
  promptFailure: (error) =>
    errorName(error) === CLOUD_CHAT_USAGE_LIMIT_ERROR_NAME
      ? { stopReason: 'rate_limit', failureDetail: error.message }
      : undefined
}

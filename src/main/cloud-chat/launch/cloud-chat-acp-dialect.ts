import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { AcpDialect } from '../../acp/acp-dialects/acp-dialect'
import { CLOUD_CHAT_BUSY_ERROR_NAME } from '../bridge/cloud-chat-busy-error'

const busyDataSchema = lazyZodSchema(() =>
  z.looseObject({ errorName: z.literal(CLOUD_CHAT_BUSY_ERROR_NAME) })
)

export const CLOUD_CHAT_ACP_DIALECT: AcpDialect = {
  // An earlier turn can outlive the process that started it; the cloud takes one at a time.
  promptBusy: (error) => busyDataSchema.safeParse(error.data).success
}

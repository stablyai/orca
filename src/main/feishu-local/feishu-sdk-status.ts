import { z } from 'zod'
import { FeishuHostError, type FeishuProblem } from './feishu-cli-status'

const SDK_PERMISSION_CODES = new Set([230027, 99991672])
const SUBSCRIPTION_MESSAGE = /not subscribed|event subscription|subscribe[^.]*event/i
const MESSAGE_CODE = /code=(\d+)/

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : (z.string().safeParse(error).data ?? '')
}

function errorCode(error: unknown): number | undefined {
  const parsed = z
    .object({
      response: z.object({ data: z.object({ code: z.number() }) }).optional(),
      code: z.number().optional()
    })
    .safeParse(error).data
  const fromMessage = MESSAGE_CODE.exec(errorText(error))?.[1]
  return (
    parsed?.response?.data.code ?? parsed?.code ?? (fromMessage ? Number(fromMessage) : undefined)
  )
}

/** Feishu's SDK watcher reports setup refusals as codes or text; unknown failures stay retryable. */
export function feishuSdkProblem(error: unknown): FeishuProblem {
  if (error instanceof FeishuHostError) {
    return error.problem
  }
  const code = errorCode(error)
  if (code !== undefined && SDK_PERMISSION_CODES.has(code)) {
    return 'permission'
  }
  return SUBSCRIPTION_MESSAGE.test(errorText(error)) ? 'subscription' : 'retrying'
}

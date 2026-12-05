import { Agent } from 'node:https'
import type { defaultHttpInstance } from '@larksuiteoapi/node-sdk'

const REQUEST_TIMEOUT = 20_000
const MAX_CONTENT_LENGTH = 1024 * 1024

/** Normal Feishu transports trust Node's default roots, never the QR lease's merged CA. */
export const FEISHU_TRUSTED_HTTPS_AGENT = new Agent({ keepAlive: true })

type FeishuHttpParent = Pick<typeof defaultHttpInstance, 'create'>

/** Axios `create` inherits the parent's defaults, so httpsAgent must be explicit. */
export function createFeishuTransportHttpInstance(
  parent: FeishuHttpParent,
  signal: AbortSignal
): ReturnType<typeof defaultHttpInstance.create> {
  return parent.create({
    signal,
    httpsAgent: FEISHU_TRUSTED_HTTPS_AGENT,
    timeout: REQUEST_TIMEOUT,
    maxRedirects: 0,
    maxContentLength: MAX_CONTENT_LENGTH
  })
}

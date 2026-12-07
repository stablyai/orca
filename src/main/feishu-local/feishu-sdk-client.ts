import type { Cache, Client, HttpInstance } from '@larksuiteoapi/node-sdk'
import { createFeishuTransportHttpInstance } from './feishu-http-instance'

const quiet = () => {}
const logger = { error: quiet, warn: quiet, info: quiet, debug: quiet, trace: quiet }

export type FeishuClientCache = Map<Parameters<Cache['get']>[0], { value: unknown; expiry: number }>

/** A Client that shares token `cache` but binds every request, including token refreshes, to `signal`. */
export async function createFeishuSdkClient(
  appId: string,
  appSecret: string,
  signal: AbortSignal,
  cache: FeishuClientCache
): Promise<{ client: Client; httpInstance: HttpInstance }> {
  const { Client, Domain, defaultHttpInstance } = await import('@larksuiteoapi/node-sdk')
  signal.throwIfAborted()
  const transport = createFeishuTransportHttpInstance(defaultHttpInstance, signal)
  transport.interceptors.response.use((response) =>
    '$return_headers' in response.config && response.config.$return_headers
      ? { data: response.data, headers: response.headers }
      : response.data
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Axios types describe the response before the SDK's data/header interceptor runs.
  const httpInstance = transport as HttpInstance
  return {
    client: new Client({
      appId,
      appSecret,
      domain: Domain.Feishu,
      logger,
      httpInstance,
      source: 'orca',
      cache: {
        async get(key) {
          const entry = cache.get(key)
          return entry && entry.expiry > Date.now() ? entry.value : undefined
        },
        async set(key, value: unknown, expiry = Infinity) {
          cache.set(key, { value, expiry })
          return true
        }
      }
    }),
    httpInstance
  }
}

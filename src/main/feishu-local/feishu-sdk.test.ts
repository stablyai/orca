import { defaultHttpInstance } from '@larksuiteoapi/node-sdk'
import { afterEach, expect, it } from 'vitest'
import { openFeishuSdk } from './feishu-sdk'

type Request = { url: string; aborted: boolean }
type Timer = ReturnType<typeof setTimeout>

const APP_ID = 'cli_example'
const APP_SECRET = 'synthetic-secret'
const originalAdapter = defaultHttpInstance.defaults.adapter

afterEach(() => {
  defaultHttpInstance.defaults.adapter = originalAdapter
})

function installAdapter(options: { delayReactionMs?: number } = {}): Request[] {
  const requests: Request[] = []
  const adapter = (config: { url?: string; signal?: AbortSignal }) =>
    new Promise((resolve, reject) => {
      const request: Request = { url: config.url ?? '', aborted: false }
      requests.push(request)
      const reaction = request.url.includes('/reactions/')
      const response = {
        data: reaction
          ? { code: 0, data: {} }
          : { code: 0, tenant_access_token: 't-synthetic', expire: 7200 },
        status: 200,
        statusText: 'OK',
        headers: {},
        config
      }
      let timer: Timer | undefined
      const cancel = (): void => {
        if (request.aborted) {
          return
        }
        request.aborted = true
        if (timer !== undefined) {
          clearTimeout(timer)
        }
        reject(new Error('canceled'))
      }
      const finish = (): void => {
        config.signal?.removeEventListener('abort', cancel)
        resolve(response)
      }
      if (config.signal?.aborted) {
        cancel()
        return
      }
      config.signal?.addEventListener('abort', cancel, { once: true })
      timer = setTimeout(finish, reaction ? (options.delayReactionMs ?? 0) : 0)
    })
  defaultHttpInstance.defaults.adapter =
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a minimal Axios adapter double for SDK HTTP traffic.
    adapter as unknown as typeof defaultHttpInstance.defaults.adapter
  return requests
}

async function until(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  throw new Error('The expected Feishu request was not sent')
}

it('removes a reaction with a live signal after the connection signal aborted', async () => {
  const requests = installAdapter()
  const connection = new AbortController()
  const transport = await openFeishuSdk(APP_ID, APP_SECRET, connection.signal, () => undefined)
  connection.abort()

  await transport.removeReaction!('om_message', 'reaction_1', new AbortController().signal)

  expect(
    requests.some((request) => request.url.endsWith('/messages/om_message/reactions/reaction_1'))
  ).toBe(true)
  expect(requests.find((request) => request.url.includes('/reactions/'))?.aborted).toBe(false)
})

it('cancels a reaction removal when its own cleanup signal aborts', async () => {
  const requests = installAdapter({ delayReactionMs: 100 })
  const transport = await openFeishuSdk(
    APP_ID,
    APP_SECRET,
    new AbortController().signal,
    () => undefined
  )
  const cleanup = new AbortController()
  const removal = transport.removeReaction!('om_message', 'reaction_1', cleanup.signal)

  await until(() => requests.some((request) => request.url.includes('/reactions/')))
  cleanup.abort()

  await expect(removal).rejects.toThrow()
  expect(requests.find((request) => request.url.includes('/reactions/'))?.aborted).toBe(true)
})

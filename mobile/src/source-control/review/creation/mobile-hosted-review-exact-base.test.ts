import { expect, it } from 'vitest'
import type { SendRequestOptions } from '../../../transport/rpc/unvalidated-rpc-request-port'
import type { RpcResponse } from '../../../transport/rpc/rpc-wire-types'
import { sendMobileHostedReviewCreate } from './mobile-hosted-review-operations'

const params = {
  repo: 'id:sample',
  worktree: 'id:sample::workspace',
  provider: 'gitea',
  base: 'refs/heads/origin/topic',
  title: 'Review change'
} as const

function connection(capabilities: string[]) {
  const sent: { method: string; params: unknown; envelope: unknown }[] = []
  const client = {
    getState: () => 'connected',
    onStateChange: () => () => {},
    sendRequest: async (
      method: string,
      payload: unknown,
      options?: SendRequestOptions
    ): Promise<RpcResponse> => {
      options?.beforeSend?.()
      sent.push({ method, params: payload, envelope: options?.envelope })
      return {
        id: 'fixture',
        ok: true,
        result:
          method === 'status.get'
            ? {
                capabilities,
                runtimeId: 'test-runtime',
                hostDescriptor: { installationId: 'test-installation' }
              }
            : { ok: true, number: 17, url: 'https://example.test/review/17' }
      }
    }
  }
  return { client, sent }
}

it('checks an exact base before sending a create request to a paired host', async () => {
  const old = connection([])
  await expect(sendMobileHostedReviewCreate(old.client, params)).rejects.toThrow(
    'newer Orca server'
  )
  expect(old.sent.map(({ method }) => method)).toEqual(['status.get'])

  const current = connection(['hostedReview.exact-base.v1'])
  await sendMobileHostedReviewCreate(current.client, params)
  expect(current.sent.at(-1)).toMatchObject({
    method: 'hostedReview.create',
    params,
    envelope: {
      expectedRuntimeSource: { runtimeId: 'test-runtime', sourceId: 'test-installation' }
    }
  })

  await sendMobileHostedReviewCreate(old.client, { ...params, base: 'origin/main' })
  expect(old.sent.map(({ method }) => method)).toEqual(['status.get', 'hostedReview.create'])
})

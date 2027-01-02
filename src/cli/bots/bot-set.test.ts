import { describe, expect, it } from 'vitest'
import type { HandlerContext } from '../dispatch/dispatch'
import { resolveBotProjectBinding } from './bot-set'

describe('resolveBotProjectBinding', () => {
  it('fails instead of saving an unvalidated binding when project.list fails', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: resolveBotProjectBinding reads only call.
    const client = {
      call: async (method: string) => {
        if (method === 'project.list') {
          throw new Error('project list failed')
        }
        throw new Error(`unexpected method ${method}`)
      }
    } as unknown as HandlerContext['client']

    await expect(resolveBotProjectBinding(client, ['my-app'])).rejects.toThrow(
      "Could not list the host's Projects to check --project, so nothing was changed."
    )
  })
})

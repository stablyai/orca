import { expect, it, vi } from 'vitest'
import * as z from 'zod'
import { parseArgs, validateCommandAndFlags } from '../arguments/args'
import { dispatch } from '../dispatch/dispatch'
import { RuntimeClient } from '../runtime/client'
import { RuntimeConnectionLostError } from '../runtime/connection/types'
import { COMMAND_SPECS } from '../specs'

it('omits the name selector on an explicit group thread retry, even for an older host', async () => {
  const client = new RuntimeClient()
  const requests: unknown[] = []
  vi.spyOn(client, 'call').mockImplementation(async (method, params) => {
    requests.push({ method, params })
    throw new RuntimeConnectionLostError('runtime_unavailable', 'Lost reply')
  })
  const create = (...extra: string[]) => {
    const argv = [
      'bot',
      'group-thread',
      'create',
      '--group',
      'Release',
      '--title',
      'Check',
      ...extra
    ]
    const parsed = parseArgs(
      argv,
      COMMAND_SPECS.map((spec) => spec.path),
      COMMAND_SPECS
    )
    validateCommandAndFlags(COMMAND_SPECS, parsed)
    return dispatch(parsed.commandPath, {
      flags: parsed.flags,
      client,
      cwd: process.cwd(),
      json: true
    })
  }

  const first = await create().catch((error: unknown) => error)
  const {
    data: { requestId }
  } = z.object({ data: z.object({ requestId: z.string().uuid() }) }).parse(first)
  await expect(create('--request-id', requestId)).rejects.toMatchObject({ data: { requestId } })
  expect(requests).toEqual([
    { method: 'bots.groups.createThread', params: { group: 'Release', title: 'Check', requestId } },
    {
      method: 'bots.groups.createThread',
      params: { groupId: 'Release', title: 'Check', requestId }
    }
  ])
})

import { expect, it, vi } from 'vitest'
import { parseArgs } from '../arguments/args'
import { dispatch } from '../dispatch/dispatch'
import { RuntimeClient } from '../runtime/client'

it('rejects an empty resume flag before registering a quota wait', async () => {
  const { commandPath, flags } = parseArgs([
    'automations',
    'quota-wait',
    '--resume=',
    '--bot=Docs',
    '--prompt=Review the parser'
  ])
  const client = new RuntimeClient(process.cwd(), 1000, null, null)
  vi.spyOn(client, 'call').mockRejectedValue(new Error('Unexpected quota wait request'))

  await expect(
    dispatch(commandPath, { flags, client, cwd: process.cwd(), json: true })
  ).rejects.toThrow('Missing required --resume')
})

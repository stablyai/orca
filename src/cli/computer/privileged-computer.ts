import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'
import type { CommandHandler } from '../dispatch/dispatch'
import { getRequiredStringFlag } from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import { printResult } from '../output/command-result-output'

export const privilegedComputerRun: CommandHandler = async ({ flags, client, json }) => {
  const pane = getRequiredStringFlag(flags, 'pane')
  if (pane !== 'accessibility' && pane !== 'screenshots') {
    throw new RuntimeClientError('invalid_argument', 'Choose accessibility or screenshots.')
  }
  const result = await client.call<RpcResultByMethod['computer.privilegedRun']>(
    'computer.privilegedRun',
    { pane },
    { timeoutMs: 130_000 }
  )
  printResult(
    result,
    json,
    () => 'Complete permission consent directly in macOS. Orca has not granted permission.'
  )
}

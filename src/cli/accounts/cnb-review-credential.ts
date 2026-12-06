import { readStdin } from '../arguments/flag-or-stdin-payload'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { rejectRemoteSelectionFlags } from '../dispatch/remote-selection-flag-rejection'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'

function requireLocalServer({ flags, client }: HandlerContext): void {
  const guidance = 'Run this command on the Orca server that owns the CNB credential.'
  rejectRemoteSelectionFlags(flags, `CNB credential commands. ${guidance}`)
  if (client.isRemote) {
    throw new RuntimeClientError('invalid_argument', guidance)
  }
}

export const CNB_CREDENTIAL_HANDLERS: Record<string, CommandHandler> = {
  'account cnb set': async (ctx) => {
    requireLocalServer(ctx)
    const token = (await readStdin('CNB token')).trim()
    if (!token) {
      throw new RuntimeClientError('invalid_argument', 'Missing CNB token from stdin')
    }
    const result = await ctx.client.call('cnb.saveReviewToken', { token })
    printResult(result, ctx.json, () => 'CNB credential saved on this server.')
  },
  'account cnb clear': async (ctx) => {
    requireLocalServer(ctx)
    const result = await ctx.client.call('cnb.clearReviewToken')
    printResult(result, ctx.json, () => 'CNB credential removed from this server.')
  }
}

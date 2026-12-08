import { createInterface } from 'node:readline/promises'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { rejectRemoteSelectionFlags } from '../dispatch/remote-selection-flag-rejection'
import { getOptionalStringFlag } from '../arguments/flags'
import { readStdin } from '../arguments/flag-or-stdin-payload'

type WorkerLoginState = { agent: 'claude'; accountId: string; hasWorkerLogin: boolean }
type WorkerLoginList = {
  claude: { accountId: string; email: string; hasWorkerLogin: boolean }[]
}

function rejectRemote(ctx: HandlerContext, command: string): void {
  rejectRemoteSelectionFlags(
    ctx.flags,
    `\`${command}\`. Run it on the computer that coordinates the workers.`
  )
}

function requireClaudeAccount(ctx: HandlerContext): string {
  const agent = getOptionalStringFlag(ctx.flags, 'agent') ?? 'claude'
  if (agent !== 'claude') {
    throw new RuntimeClientError(
      'invalid_argument',
      'Worker logins are Claude setup tokens; a Codex worker gets its login from the coordinator.'
    )
  }
  const accountId = getOptionalStringFlag(ctx.flags, 'account')
  if (!accountId) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Missing --account <id>; `orca account list` prints the ids.'
    )
  }
  return accountId
}

/** A pasted token, never a flag, so it stays out of shell history and process lists. */
async function readToken(): Promise<string> {
  if (!process.stdin.isTTY) {
    return (await readStdin('token')).trim()
  }
  const prompt = createInterface({ input: process.stdin, output: process.stderr })
  try {
    return (
      await prompt.question('Paste the `claude setup-token` value, then press Enter: ')
    ).trim()
  } finally {
    prompt.close()
  }
}

export const WORKER_LOGIN_HANDLERS: Record<string, CommandHandler> = {
  'account worker-login set': async (ctx) => {
    rejectRemote(ctx, 'orca account worker-login set')
    const accountId = requireClaudeAccount(ctx)
    const token = await readToken()
    const response = await ctx.client.call<WorkerLoginState>('accounts.workerLoginSet', {
      agent: 'claude',
      accountId,
      token
    })
    printResult(response, ctx.json, (state) => `Saved a worker login for ${state.accountId}.`)
  },
  'account worker-login clear': async (ctx) => {
    rejectRemote(ctx, 'orca account worker-login clear')
    const accountId = requireClaudeAccount(ctx)
    const response = await ctx.client.call<WorkerLoginState>('accounts.workerLoginClear', {
      agent: 'claude',
      accountId
    })
    printResult(response, ctx.json, (state) => `Removed the worker login for ${state.accountId}.`)
  },
  'account worker-login list': async (ctx) => {
    rejectRemote(ctx, 'orca account worker-login list')
    const response = await ctx.client.call<WorkerLoginList>('accounts.workerLoginList', {})
    printResult(response, ctx.json, (list) =>
      list.claude.length === 0
        ? 'No saved Claude accounts.'
        : list.claude
            .map(
              (row) =>
                `${row.accountId}  ${row.email}  ${row.hasWorkerLogin ? 'worker login saved' : 'no worker login'}`
            )
            .join('\n')
    )
  }
}

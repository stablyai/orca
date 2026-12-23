import { createInterface } from 'node:readline'
import {
  ANTIGRAVITY_ACCOUNT_ACTION_TIMEOUT_MS,
  type AntigravityAccountSelectResult,
  type AntigravityAccountState,
  type AntigravityAccountTarget,
  type AntigravityChatSignInStartResult,
  type AntigravityChatSignInState,
  type AntigravityChatSignInStatus
} from '../../shared/agent-accounts/antigravity/antigravity-account-types'
import {
  ANTIGRAVITY_ACCOUNTS_RUNTIME_CAPABILITY,
  ANTIGRAVITY_CHAT_SIGN_IN_WAIT_RUNTIME_CAPABILITY
} from '../../shared/remote-runtime/protocol/account-runtime-capabilities'
import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { HandlerContext } from '../dispatch/dispatch'
import { printResult } from '../output/command-result-output'
import { resolveInvokedCliCommand } from '../orchestration/recovery/runtime-compatibility'
import { RuntimeClientError } from '../runtime/connection/types'
import { formatAntigravityAccounts } from './account-list-format'
import { getWslAccountTarget } from './account-wsl-location'
import { processInterrupts } from './auth-interrupts'
import { assertHostCapability, driveHostSignInAs, type HostSignInFlow } from './host-sign-in-driver'

async function supportsAntigravityAccounts({ client }: HandlerContext): Promise<boolean> {
  const status = await client.call<RuntimeStatus>('status.get')
  return status.result.capabilities?.includes(ANTIGRAVITY_ACCOUNTS_RUNTIME_CAPABILITY) ?? false
}

function antigravityTarget(cwd: string): AntigravityAccountTarget {
  return getWslAccountTarget(cwd) ?? { runtime: 'host' }
}

function formatAntigravitySelection(state: AntigravityAccountSelectResult): string {
  const roster = formatAntigravityAccounts(state)
  if (!state.runningSessions) {
    return roster
  }
  const { notMoved, restarting, fresh = 0 } = state.runningSessions
  const lines = [roster]
  if (notMoved > 0) {
    lines.push(
      notMoved === 1
        ? '1 running terminal stayed on its previous account.'
        : `${notMoved} running terminals stayed on their previous account.`
    )
  }
  if (restarting > 0) {
    lines.push(
      restarting === 1
        ? '1 terminal restart was queued.'
        : `${restarting} terminal restarts were queued.`
    )
  }
  if (fresh > 0) {
    lines.push(
      fresh === 1
        ? '1 of the queued restarts is set to start a new conversation.'
        : `${fresh} of the queued restarts are set to start new conversations.`
    )
  }
  return lines.join('\n')
}

export function antigravityAccounts(ctx: HandlerContext) {
  const { client, cwd, json } = ctx
  const target = antigravityTarget(cwd)
  const read = async () => {
    if (!(await supportsAntigravityAccounts(ctx))) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        'Update or restart this Orca host to manage Antigravity accounts.'
      )
    }
    return client.call<AntigravityAccountState>('accounts.antigravityList', target)
  }
  // Selecting or removing reads agy's login, which may wait on a macOS keychain dialog.
  const timeoutMs = ANTIGRAVITY_ACCOUNT_ACTION_TIMEOUT_MS
  return {
    label: 'Antigravity',
    // Why: the native `agy` login is always one of the saved accounts; there is no
    // separate system sign-in to fall back to.
    hasSystemDefault: false,
    choices: async () =>
      (await read()).result.accounts.map((account) => ({
        id: account.id,
        names: [account.email, account.displayName, account.subject]
      })),
    list: async () => printResult(await read(), json, formatAntigravityAccounts),
    select: async (accountId: string | null) => {
      if (accountId === null) {
        throw new RuntimeClientError('invalid_argument', 'Antigravity has no system default.')
      }
      printResult(
        await client.call<AntigravityAccountSelectResult>(
          'accounts.antigravitySelect',
          { target, accountId },
          { timeoutMs }
        ),
        json,
        formatAntigravitySelection
      )
    },
    remove: async (accountId: string) =>
      printResult(
        await client.call<AntigravityAccountState>(
          'accounts.antigravityRemove',
          { target, accountId },
          { timeoutMs }
        ),
        json,
        formatAntigravityAccounts
      )
  }
}

type AgySignIn = HostSignInFlow & { url?: string; expiresAt?: number }
// Wait answers with the host's status, Cancel with the flow alone.
type AgyAnswer = AntigravityChatSignInStatus | AntigravityChatSignInState | null

/** The host's sign-in in the driver's words; an expired page is a failure. */
function agySignIn(flowId: string, answer: AgyAnswer): AgySignIn {
  const { revision, flow } = answer && 'auth' in answer ? answer : { revision: 0, flow: answer }
  if (!flow) {
    return { flowId, revision, phase: 'failed' }
  }
  if (flow.phase === 'expired') {
    return {
      flowId,
      revision,
      phase: 'failed',
      error: 'The sign-in timed out. Run the command again.'
    }
  }
  const verify = flow.verificationUrl ? ` Verify the account at ${flow.verificationUrl}` : ''
  return {
    flowId,
    revision,
    phase: flow.phase,
    url: flow.url,
    expiresAt: flow.expiresAt,
    ...(flow.error ? { error: `${flow.error}${verify}` } : {})
  }
}

/** Sends the first pasted line agy takes; a refused one prints why and keeps listening. */
function relayPastedCode(ctx: HandlerContext, flowId: string): () => void {
  const lines = createInterface({ input: process.stdin, terminal: false })
  let sent = false
  lines.on('line', (line) => {
    if (sent || !line.trim()) {
      return
    }
    sent = true
    void ctx.client
      .call('accounts.antigravityChatSignInComplete', { flowId, callbackUrl: line.trim() })
      .then(() => process.stderr.write('Got it. Finishing…\n'))
      .catch((error: unknown) => {
        sent = false
        process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
      })
  })
  return () => lines.close()
}

/** Signs this host's agy in to another Google account and saves it beside the one agy had. */
export async function addAntigravityAccount(ctx: HandlerContext): Promise<void> {
  if (getWslAccountTarget(ctx.cwd)) {
    throw new RuntimeClientError(
      'invalid_argument',
      "This signs in the host's agy, not WSL's. Run it from a folder outside WSL."
    )
  }
  await assertHostCapability(
    ctx,
    ANTIGRAVITY_CHAT_SIGN_IN_WAIT_RUNTIME_CAPABILITY,
    'Update or restart this Orca host to add Antigravity accounts from the terminal.'
  )
  // changeAccount saves agy's current login first and the new one after, as Settings' Add account does.
  const started = await ctx.client.call<AntigravityChatSignInStartResult>(
    'accounts.antigravityChatSignInStart',
    { intent: 'changeAccount' },
    { timeoutMs: ANTIGRAVITY_ACCOUNT_ACTION_TIMEOUT_MS }
  )
  const { flowId } = started.result
  const cli = resolveInvokedCliCommand()
  const done = await driveHostSignInAs(ctx, {
    flow: agySignIn(flowId, started.result.status ?? null),
    read: (answer: AgyAnswer) => agySignIn(flowId, answer),
    methods: {
      wait: 'accounts.antigravityChatSignInWait',
      cancel: 'accounts.antigravityChatSignInCancel'
    },
    interrupts: processInterrupts,
    onWaiting: async ({ url, expiresAt }) => {
      const time = { hour: '2-digit', minute: '2-digit', timeZoneName: 'short' } as const
      const expiry =
        expiresAt === undefined
          ? []
          : [`The link works until ${new Date(expiresAt).toLocaleTimeString([], time)}.`]
      process.stderr.write(
        [
          'Open this link in a browser on any device and sign in to Google:',
          '',
          `  ${url}`,
          '',
          'Then paste the code Google shows, or the address of the page you land on, here.',
          ...expiry,
          'Waiting… (Ctrl+C to cancel)',
          ''
        ].join('\n')
      )
      return relayPastedCode(ctx, flowId)
    },
    interrupted: {
      finished: `Interrupted, but the sign-in had already finished. See it with \`${cli} account list --agent antigravity\`.`,
      unconfirmed: `Interrupted, and the host didn't confirm the sign-in stopped. Run \`${cli} account list --agent antigravity\` to check.`
    }
  })
  if (done.phase !== 'signedIn') {
    throw new RuntimeClientError(
      'sign_in_failed',
      done.error ?? (done.phase === 'cancelled' ? 'The sign-in was cancelled.' : 'Sign-in failed.')
    )
  }
  // The host already saved the account; a list that can't be read doesn't undo the add.
  const list = await ctx.client
    .call<AntigravityAccountState>('accounts.antigravityList', { runtime: 'host' })
    .catch((error: unknown) => {
      const reason = error instanceof Error ? error.message : String(error)
      process.stderr.write(
        `Antigravity account added, but the account list couldn't be read: ${reason}\nSee it with \`${cli} account list --agent antigravity\`.\n`
      )
      return null
    })
  if (list) {
    printResult(list, ctx.json, formatAntigravityAccounts)
  }
}

/** The Antigravity block for the full `orca account list`, or null on a host that cannot read it. */
export async function readAntigravityAccountsForList(
  ctx: HandlerContext
): Promise<AntigravityAccountState | null> {
  if (!(await supportsAntigravityAccounts(ctx))) {
    return null
  }
  // Why: a host can advertise the capability yet have no native credential adapter
  // (Linux Secret Service today). The overview must still show every other provider;
  // `orca account list --agent antigravity` keeps reporting the reason.
  try {
    const response = await ctx.client.call<AntigravityAccountState>(
      'accounts.antigravityList',
      antigravityTarget(ctx.cwd)
    )
    return response.result
  } catch {
    return null
  }
}

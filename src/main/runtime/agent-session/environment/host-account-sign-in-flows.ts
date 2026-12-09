import { stripAnsiEscapeSequences } from '../../../../shared/terminal/protocol/escape/ansi-escape-sequences'
import { CODEX_LOGIN_CANCELLED_MESSAGE } from '../../../../shared/agent-accounts/codex/codex-auth-errors'
import {
  HOST_ACCOUNT_SIGN_IN_FAILURE_COPY,
  HOST_ACCOUNT_SIGN_IN_OWNER_SILENCE_MS,
  isHostAccountSignInPage,
  type HostAccountSignInChannel,
  type HostAccountSignInPrompt,
  type HostAccountSignInProvider,
  type HostAccountSignInStatus
} from '../../../../shared/agent-accounts/host-account-sign-in-types'
import { CallerOwnedSignInFlows } from '../../caller-owned-sign-in-flows'
import type { CallerOwnedSignInStatus } from '../../caller-owned-sign-in-contract'
import { ellipsizeCodeUnits } from '../../../../shared/text/surrogate-safe-text-slice'

const MAX_ERROR_CHARS = 600
// Claude and Codex print their link within seconds; silence past this means the link went unrecognized or the login hung.
const PROMPT_DEADLINE_MS = 60_000
// Why above a minute: a client following its flow asks at least every 35 s.
const OWNER_TAKE_OVER_MS = 60_000
const LOGIN_CANCELLED_MESSAGES = new Set([
  'Claude sign-in was cancelled.',
  CODEX_LOGIN_CANCELLED_MESSAGE
])

type HostAccountSignInResult = Pick<HostAccountSignInStatus, 'claude' | 'codex'>

export type HostAccountSignInRunner = (
  provider: HostAccountSignInProvider,
  channel: HostAccountSignInChannel,
  accountId: string | undefined
) => Promise<HostAccountSignInResult>

/** Whether a client elsewhere can sign accounts in on a host running `platform`. */
export function hostAccountSignInRunsOn(platform: NodeJS.Platform): boolean {
  return platform !== 'win32'
}

/** One start's ask: re-authenticate a saved account, and/or (Orca Cloud) run the login's browser
 *  flow whose localhost callback the client forwards here. A bare string is an account id. */
export type HostAccountSignInInput = { accountId?: string; callback?: boolean }

/** The running callback flow's port and end, recorded from its own run (one flow runs at a time). */
type CallbackRun = { port: number | undefined; ended: AbortSignal }

/** Claude/Codex logins run on this host for a client elsewhere (#20009); an account id signs that
 *  saved account in again instead of adding one. */
export class HostAccountSignInFlows extends CallerOwnedSignInFlows<
  HostAccountSignInProvider,
  HostAccountSignInPrompt,
  string,
  HostAccountSignInResult,
  HostAccountSignInInput
> {
  private readonly callbackRun: { current: CallbackRun | null }

  constructor(run: HostAccountSignInRunner, platform: NodeJS.Platform = process.platform) {
    const callbackRun: { current: CallbackRun | null } = { current: null }
    super(
      (provider, channel, input) => {
        if (!input?.callback) {
          return run(provider, channel, input?.accountId)
        }
        const record: CallbackRun = { port: undefined, ended: channel.signal }
        callbackRun.current = record
        return run(
          provider,
          {
            ...channel,
            callback: true,
            onPrompt: (prompt) => {
              record.port = prompt.callbackPort
              channel.onPrompt(prompt)
            }
          },
          input.accountId
        ).finally(() => {
          if (callbackRun.current === record) {
            callbackRun.current = null
          }
        })
      },
      {
        refuseStart: (input) =>
          hostAccountSignInRunsOn(platform)
            ? null
            : input?.accountId
              ? 'Signing in again from another device is not available on Windows hosts yet. Sign in again on that host.'
              : 'Adding accounts from another device is not available on Windows hosts yet. Run `orca account add` in a terminal on that host.',
        // A callback (browser) start and a code-only start are different sign-ins.
        startKey: (input) =>
          input?.accountId || input?.callback
            ? `${input.accountId ?? ''}${input.callback ? '#callback' : ''}`
            : undefined,
        acceptsPrompt: (provider, prompt) => isHostAccountSignInPage(provider, prompt.url),
        acceptsCode: (prompt) => prompt?.needsCode === true,
        describeFailure,
        promptDeadlineMs: PROMPT_DEADLINE_MS,
        ownerSilenceMs: HOST_ACCOUNT_SIGN_IN_OWNER_SILENCE_MS,
        ownerTakesOverAfterMs: OWNER_TAKE_OVER_MS,
        busyMessage:
          'Another account sign-in is already running on this host. Finish or cancel it first.'
      }
    )
    this.callbackRun = callbackRun
  }

  override start(
    owner: string,
    provider: HostAccountSignInProvider,
    input?: string | HostAccountSignInInput
  ): CallerOwnedSignInStatus<
    HostAccountSignInProvider,
    HostAccountSignInPrompt,
    HostAccountSignInResult
  > {
    return super.start(owner, provider, typeof input === 'string' ? { accountId: input } : input)
  }

  /** The callback port `owner` may reach on this host: only its own flow, only while it waits in the browser. */
  callbackTarget(owner: string, flowId: string): { port: number; ended: AbortSignal } | null {
    const active = this.activeFlow()
    const run = this.callbackRun.current
    if (
      !active ||
      active.owner !== owner ||
      active.flowId !== flowId ||
      !run ||
      run.ended.aborted ||
      run.port === undefined
    ) {
      return null
    }
    return { port: run.port, ended: run.ended }
  }
}

function describeFailure(raw: string): { error: string; errorCode?: string } {
  const message = stripAnsiEscapeSequences(raw).trim()
  // Without our cancel, login cancellation means another host account action superseded this flow.
  if (LOGIN_CANCELLED_MESSAGES.has(message)) {
    return { error: HOST_ACCOUNT_SIGN_IN_FAILURE_COPY.superseded, errorCode: 'superseded' }
  }
  return { error: ellipsizeCodeUnits(message, MAX_ERROR_CHARS) }
}

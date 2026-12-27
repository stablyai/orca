// google.*: this host's Google client, the accounts signed in on it, and which bots may use them.
// Tokens stay on this host; clients see emails and per-service states only.
import { SHARE_BY_BOT, SHARE_SCOPED } from '#shared/bots/sharing/bot-share-rpc-methods'
import { botShareScopedView } from '../../../../bots/team-share/bot-share-scoped-view'
import { readGoogleStatus } from './google-status-read'
import { GOOGLE_OWNER_ONLY, readGoogleRefusal } from '../../../../bots/connectors/bot-google-access'
import { botOfToken } from '../../../../bots/access/bot-of-caller'
import type { GoogleConnect } from '../../../../google/google-connect'
import { googleSetupRuns } from '../../../../google/google-setup-runs'
import { resolveGoogleConnect } from '../../../../google/google-connect-slot'
import type { GoogleStatusView } from '#shared/google/google-connect-types'
import {
  botAskerKeys,
  botOtherAskers,
  googleWhoCanAskWarning
} from '#shared/google/google-who-can-ask-warning'
import {
  GoogleBotAccessSetParams,
  GoogleBotConnectedParams,
  GoogleClientExportParams,
  GoogleClientImportParams,
  GoogleDefaultSetParams,
  GoogleDisconnectParams,
  GoogleFinishSignInParams,
  GoogleSignInFlowParams,
  GoogleSignInStartParams,
  GoogleSignInWaitParams,
  GoogleStatusParams
} from '#shared/rpc-contract/google-params'
import type { Bot } from '#shared/bot-types'
import { BotFailureError } from '#shared/bots/core/bot-failure-copy'
import { defineMethod, InvalidArgumentError, type RpcContext } from '../../core'
import { isAgentRpcCaller, rpcCallerOperationKey } from '../../callers/rpc-caller-identity'
import { googleCallerAccount } from '../../google-caller-api'
import { botGoogleAccess } from '#shared/google/google-bot-accounts'
import { tellBotCardAnswer } from '../bots/requests/offer-answer'
import { isOlderGooglePhone } from '../../google-readonly-phone'
import { HostCopyError } from '#shared/host-copy/host-copy-error'

const GOOGLE_UNAVAILABLE = 'Google is not available on this computer. Update Orca on it.'

async function google(): Promise<GoogleConnect> {
  const installed = await resolveGoogleConnect()
  if (!installed) {
    throw new Error(GOOGLE_UNAVAILABLE)
  }
  return installed
}

function flowOwner({ caller }: Pick<RpcContext, 'caller'>): string {
  if (!caller) {
    throw new Error('This client cannot sign Google in on this computer.')
  }
  return rpcCallerOperationKey(caller)
}

/** A bot's token, even an ended one, is refused; no token is the owner's terminal, Settings or phone. */
function refuseFromBot(botToken: string | undefined, context: RpcContext): void {
  if (botOfToken(context.runtime, botToken, context.pairedDeviceId).kind !== 'owner') {
    throw new InvalidArgumentError(GOOGLE_OWNER_ONLY)
  }
}

async function pickAccount(connect: GoogleConnect, wanted: string | undefined): Promise<string> {
  if (wanted) {
    return wanted
  }
  const accounts = await connect.accounts()
  if (accounts.length === 1 && accounts[0]) {
    return accounts[0].email
  }
  throw new InvalidArgumentError(
    accounts.length === 0
      ? 'No Google account is connected on this computer.'
      : `Name the account with --account: ${accounts.map((account) => account.email).join(', ')}.`
  )
}

/** What the bot reads when its owner's Connect card signs in an account: a fact, not an order. */
export function googleConnectedLine(account: string, defaultAccount: string | null): string {
  if (!defaultAccount) {
    return `Connected Google account ${account}.`
  }
  return account === defaultAccount
    ? `Connected Google account ${account} (now the default).`
    : `Connected Google account ${account} (the default stays ${defaultAccount}).`
}

// `workspace`: anyone who can run commands here could run the sign-in in a terminal anyway.
const GOOGLE_ASKERS_CHANGED =
  'Who can ask changed while you were confirming. Review it and turn Google on again.'

function sameKeys(shown: readonly string[], current: readonly string[]): boolean {
  const a = new Set(shown)
  const b = new Set(current)
  return a.size === b.size && [...a].every((key) => b.has(key))
}

function sameGoogleAccess(
  read: { on: boolean; accounts?: readonly string[] },
  current: Pick<Bot, 'google' | 'googleAccounts'>
): boolean {
  const before = botGoogleAccess({ google: read.on, googleAccounts: read.accounts?.slice() })
  const now = botGoogleAccess(current)
  return before.kind === 'some' && now.kind === 'some'
    ? sameKeys(before.accounts, now.accounts)
    : before.kind === now.kind
}

export const GOOGLE_METHODS = [
  defineMethod({
    name: 'google.status',
    permission: 'workspace',
    share: SHARE_SCOPED,
    callers: { phone: 'execution-host', teammate: { class: 'filtered', hostWindow: 'none' } },
    params: GoogleStatusParams,
    handler: async (params, context): Promise<GoogleStatusView> => {
      const connect = await google()
      const share = botShareScopedView(context)?.['google.status']
      if (!share) {
        return readGoogleStatus(
          connect,
          params.check ? 'check' : 'recover',
          context.runtime,
          botOfToken(context.runtime, params.botToken, context.pairedDeviceId)
        )
      }
      // A teammate reads it as the shared bot does, without running a check of its tokens.
      if (!share.bot) {
        throw new InvalidArgumentError('bot_not_found')
      }
      return share.view(
        await readGoogleStatus(connect, 'stored', context.runtime, { kind: 'bot', bot: share.bot })
      )
    }
  }),
  defineMethod({
    name: 'google.client.import',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'accountWide' },
    params: GoogleClientImportParams,
    handler: async ({ botToken, file, setup }, ctx) => {
      refuseFromBot(botToken, ctx)
      const connect = await google()
      if (setup) {
        await googleSetupRuns().load(setup.botId)
        if (!ctx.runtime.bots.list().some((bot) => bot.id === setup.botId)) {
          throw new InvalidArgumentError('No such bot.')
        }
        const run = googleSetupRuns().get(setup.botId)
        if (run?.id !== setup.runId || run.state === 'cancelled' || run.state === 'done') {
          throw new InvalidArgumentError('This Google setup changed. Use the latest card in Home.')
        }
      }
      return { client: await connect.importClient(file) }
    }
  }),
  defineMethod({
    name: 'google.client.export',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'accountWide' },
    params: GoogleClientExportParams,
    handler: async ({ botToken }, ctx) => {
      refuseFromBot(botToken, ctx)
      return { file: await (await google()).exportClient() }
    }
  }),
  defineMethod({
    name: 'google.signIn.start',
    permission: 'workspace',
    share: 'not-shared',
    // Its page opens in Orca's browser on the host, whose own loopback takes the return.
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GoogleSignInStartParams,
    handler: async ({ botToken, callerLoopbackPort, account, services, currentApp }, ctx) => {
      refuseFromBot(botToken, ctx)
      const connect = await google()
      if (currentApp && account && services?.includes('gmail') && isOlderGooglePhone(ctx)) {
        const existing = (await connect.accounts()).find(
          (entry) => entry.email.toLowerCase() === account.toLowerCase()
        )
        if (existing?.choices?.includes('gmail-readonly')) {
          throw new HostCopyError('googleReadOnlyPhoneUpdateRequired')
        }
      }
      // Only a person at this host sees a browser opened here; a paired device opens its own.
      const here = ctx.caller?.kind === 'local-cli' || ctx.caller?.kind === 'desktop'
      return connect.startSignIn(flowOwner(ctx), {
        ...(callerLoopbackPort !== undefined ? { callerLoopbackPort } : {}),
        ...(account ? { loginHint: account } : {}),
        ...(services ? { services } : {}),
        ...(currentApp ? { currentApp } : {}),
        allowDefaultRetry: isAgentRpcCaller(ctx.caller),
        olderPhone: isOlderGooglePhone(ctx),
        openBrowser: here && callerLoopbackPort === undefined
      })
    }
  }),
  defineMethod({
    name: 'google.signIn.wait',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GoogleSignInWaitParams,
    handler: async ({ flowId, afterRevision }, ctx) =>
      (await google()).waitSignIn(flowOwner(ctx), flowId, afterRevision, ctx.signal)
  }),
  defineMethod({
    name: 'google.finishSignIn',
    permission: 'workspace',
    share: 'not-shared',
    // Pasted back only when nothing could show its page in Orca's browser (CONNECTOR_SIGN_IN_ON_PHONE_RUNTIME_CAPABILITY).
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GoogleFinishSignInParams,
    handler: async ({ flowId, address }, ctx) =>
      (await google()).finishSignIn(flowOwner(ctx), flowId, address)
  }),
  defineMethod({
    name: 'google.signIn.cancel',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GoogleSignInFlowParams,
    handler: async ({ flowId }, ctx) => (await google()).cancelSignIn(flowOwner(ctx), flowId)
  }),
  defineMethod({
    name: 'google.disconnect',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'accountWide' },
    params: GoogleDisconnectParams,
    handler: async ({ botToken, account, revoke }, ctx) => {
      refuseFromBot(botToken, ctx)
      const connect = await google()
      return connect.disconnect(await pickAccount(connect, account), revoke === true)
    }
  }),
  defineMethod({
    name: 'google.default.set',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'accountWide' },
    params: GoogleDefaultSetParams,
    // A bot with Google on may switch the default when its owner asks; it only picks among connected accounts.
    handler: async ({ botToken, account }, ctx) => {
      const refusal = readGoogleRefusal(ctx.runtime, botToken, ctx.pairedDeviceId)
      if (refusal) {
        throw new InvalidArgumentError(refusal)
      }
      // A bot limited to some accounts may only pick among them.
      await googleCallerAccount({ botToken, account }, ctx)
      return { defaultAccount: await (await google()).setDefaultAccount(account) }
    }
  }),
  defineMethod({
    name: 'google.bot.set',
    permission: 'workspace',
    share: SHARE_BY_BOT,
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GoogleBotAccessSetParams,
    handler: async (
      { botToken, botId, on, accounts, allAccounts, basedOn, confirmedAskers },
      ctx
    ) => {
      refuseFromBot(botToken, ctx)
      ctx.runtime.bots.assertEnabled()
      const bot = await ctx.runtime.bots.update(botId, (current) => {
        if (on && confirmedAskers && !sameKeys(confirmedAskers, botAskerKeys(current))) {
          throw new InvalidArgumentError(GOOGLE_ASKERS_CHANGED)
        }
        if (on && basedOn && !sameGoogleAccess(basedOn, current)) {
          throw new BotFailureError('googleAccountsChanged')
        }
        if (!on) {
          return { google: false, googleAccounts: undefined }
        }
        if (accounts) {
          return { google: true, googleAccounts: [...new Set(accounts)] }
        }
        // A plain on (phone setup, older clients) keeps a list; only allAccounts widens it.
        const keep = current.google === true && allAccounts !== true
        return { google: true, googleAccounts: keep ? current.googleAccounts : undefined }
      })
      // Settings confirms this before turning Google on; the CLI prints it.
      const warning = on ? googleWhoCanAskWarning(bot.name, botOtherAskers(bot)) : null
      return {
        bot: {
          id: bot.id,
          name: bot.name,
          google: bot.google === true,
          ...(bot.google === true && bot.googleAccounts ? { accounts: bot.googleAccounts } : {})
        },
        ...(warning ? { warning } : {})
      }
    }
  }),
  defineMethod({
    name: 'google.bot.connected',
    permission: 'workspace',
    share: SHARE_BY_BOT,
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: GoogleBotConnectedParams,
    handler: async ({ botToken, botId, account, sessionId }, ctx) => {
      refuseFromBot(botToken, ctx)
      // The card runs in the owner's Orca; an agent's CLI never answers for it.
      if (isAgentRpcCaller(ctx.caller)) {
        throw new InvalidArgumentError(GOOGLE_OWNER_ONLY)
      }
      ctx.runtime.bots.assertEnabled()
      // Nothing reaches the bot before tellBotCardAnswer, so a failure here is a refusal: the card can
      // be pressed again.
      let line: string
      try {
        const connect = await resolveGoogleConnect()
        if (!connect) {
          throw new InvalidArgumentError(GOOGLE_UNAVAILABLE)
        }
        if (!(await connect.accounts()).some((entry) => entry.email === account)) {
          throw new InvalidArgumentError(`${account} isn't connected on this computer.`)
        }
        // Read now, not at the click: the sign-in can take minutes.
        line = googleConnectedLine(account, await connect.defaultAccount())
      } catch (error) {
        if (error instanceof InvalidArgumentError) {
          throw error
        }
        console.warn('[google] Connected card answer not sent:', error)
        return { sent: false }
      }
      return tellBotCardAnswer(ctx.runtime, botId, sessionId, line)
    }
  })
] as const

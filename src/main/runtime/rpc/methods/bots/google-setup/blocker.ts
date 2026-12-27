import type { GoogleSetupRun } from '#shared/google/google-setup-run'
import type { GoogleStatusView } from '#shared/google/google-connect-types'
import {
  googleSetupAccount,
  googleSetupBlocker,
  googleSetupKeyBlocker
} from '#shared/google/google-setup-blocker'
import { botGoogleAccess, botMayUseGoogleAccount } from '#shared/google/google-bot-accounts'
import { botTurns } from '../../../../../bots/runs/bot-automation-sessions'
import { recoverGoogleSetupCards } from '../../../../../google/google-setup-chat-cards'
import { resolveGoogleConnect } from '../../../../../google/google-connect-slot'
import { reconcileGoogleSetupFinishedOutside } from '../../../../../google/google-setup-finished-outside'
import { googleSetupRuns, type GoogleSetupActor } from '../../../../../google/google-setup-runs'
import type { RpcContext } from '../../../core'
import { isPersonRpcCaller } from '../../../callers/rpc-caller-identity'
import { requireGoogleReadOnlyClient } from '../../../google-readonly-client'
import { setupChatOf } from '../chats/setup-home'

/** This host's saved key and accounts, or null when Google isn't available here. */
export async function hostGoogle(recovery?: {
  run: GoogleSetupRun
  mayRecover: (email: string) => boolean
}): Promise<Pick<GoogleStatusView, 'client' | 'accounts' | 'clientKey'> | null> {
  const connect = await resolveGoogleConnect()
  if (!connect) {
    return null
  }
  const clientKey = await connect.clientCheck()
  const run = recovery?.run
  const recover = run?.state === 'running' && run.services?.includes('gmail-readonly')
  let accounts = recover && run.account ? null : await connect.accounts()
  const account = recover
    ? (run.account ?? googleSetupAccount(run, accounts ?? [])?.email)
    : undefined
  if (account && recovery?.mayRecover(account)) {
    accounts = await connect.accounts({
      recoverMissingGmail: true,
      only: (email) => email.toLowerCase() === account.toLowerCase() && recovery.mayRecover(email)
    })
  }
  return {
    client: await connect.client(),
    accounts: accounts ?? (await connect.accounts()),
    ...(clientKey ? { clientKey } : {})
  }
}

/** Whether the setup's key isn't in Orca; no Google here means no key. */
export function keyMissing(
  run: GoogleSetupRun,
  google: Awaited<ReturnType<typeof hostGoogle>>
): boolean {
  return !google || googleSetupKeyBlocker(run, google) !== null
}

/** The run with where it's stuck and the owner's buttons, from this host's Google and the bot's turn. */
export async function withBlocker(
  context: RpcContext,
  botId: string,
  actor: GoogleSetupActor,
  read?: GoogleSetupRun
) {
  await googleSetupRuns().load(botId)
  const saved = googleSetupRuns().get(botId)
  requireGoogleReadOnlyClient(context, saved)
  const google = await hostGoogle(
    saved && context.callerScope?.kind !== 'bot-share'
      ? {
          run: saved,
          mayRecover: (email) => {
            if (actor === 'owner') {
              return isPersonRpcCaller(context)
            }
            const bot = context.runtime.bots.list().find((entry) => entry.id === botId)
            return !!bot && botMayUseGoogleAccount(botGoogleAccess(bot), email)
          }
        }
      : undefined
  )
  const chat = setupChatOf(context.runtime, 'google', botId)
  const current = googleSetupRuns().get(botId)
  const run = reconcileGoogleSetupFinishedOutside(
    !read || current?.id === read.id ? current : read,
    google,
    chat
  )
  recoverGoogleSetupCards(chat, googleSetupRuns().get(botId))
  requireGoogleReadOnlyClient(context, run)
  const blocker = googleSetupBlocker({
    run,
    google,
    botTurnRunning: chat ? botTurns.running(chat) : null,
    now: Date.now()
  })
  // While client is open, so the bot sees a missed download before it marks the step done.
  const client = run?.steps.client?.status
  const open = run?.state === 'running' && (client === 'active' || client === 'needs-user')
  await googleSetupRuns().load(botId)
  return { run, blocker, keyMissing: open && keyMissing(run, google) }
}

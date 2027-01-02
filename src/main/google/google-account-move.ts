// The Google accounts a bot may use, on the way to the computer it moved to. They are copied: they belong to
// the computer, whose other bots go on with them, and Google lets both renew the same sign-in.
import { z } from 'zod'
import type { Bot } from '#shared/bot-types'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import {
  botGoogleAccess,
  botGoogleDefault,
  botMayUseGoogleAccount,
  googleEmailKey
} from '#shared/google/google-bot-accounts'
import {
  GoogleAccountRecordSchema,
  hasGoogleAccount,
  listGoogleAccounts,
  readGoogleDefaultAccount,
  saveGoogleAccount
} from './google-credential-store'

type Access = Pick<Bot, 'google' | 'googleAccounts'>

/** `names`: those the bot may use there, the one it takes by itself first. */
export const GoogleAccountsOnMove = lazyZodSchema(() =>
  z.object({ accounts: z.array(GoogleAccountRecordSchema), names: z.array(z.string()) })
)
export type GoogleAccountsOnMove = z.infer<typeof GoogleAccountsOnMove>

export async function googleAccountsToMove(bot: Access): Promise<GoogleAccountsOnMove | undefined> {
  const access = botGoogleAccess(bot)
  if (access.kind === 'off') {
    return undefined
  }
  const byItself = botGoogleDefault(access, await readGoogleDefaultAccount())
  const its = (await listGoogleAccounts()).filter(({ email }) =>
    botMayUseGoogleAccount(access, email)
  )
  const names = access.kind === 'some' ? access.accounts : its.map(({ email }) => email)
  const first = 'email' in byItself ? byItself.email : null
  return {
    accounts: its.flatMap((entry) => ('record' in entry ? [entry.record] : [])),
    names: [...new Set([...(first ? [first] : []), ...names.map(googleEmailKey)])]
  }
}

/** An account that is signed in here already stays as it is, and so does what was chosen for the bot here. */
export async function keepGoogleAccounts(
  { accounts, names }: GoogleAccountsOnMove,
  updateBot: (edit: (saved: Access) => Partial<Bot>) => Promise<unknown>
): Promise<void> {
  for (const account of accounts) {
    if (!(await hasGoogleAccount(account.email))) {
      await saveGoogleAccount(account)
    }
  }
  await updateBot(({ google }) =>
    google === undefined ? { google: true, googleAccounts: names } : {}
  )
}

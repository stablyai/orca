import * as z from 'zod'
import {
  trimTypedEmail,
  type AccountDeletionStartResult
} from '../../../src/shared/orca-profiles/account-deletion'
import { lazyZodSchema } from '../../../src/shared/schema/lazy-zod-schema'
import type { PhoneAccount } from './phone-account'
import { isSameSignIn, type PhoneAccountStore, type PhoneSession } from './phone-account-store'
import type { ServiceAnswer, SignInService } from './sign-in-service'

type Deletion = Pick<PhoneAccount, 'previewDeletion' | 'startDeletion'>

const OFF = 'unconfigured'
const NO_ANSWER = 'no_answer'
const NOT_SENT = 'reconnect_required'

/** While signing in is off. */
export const noAccountDeletion: Deletion = {
  previewDeletion: async () => ({ status: OFF }),
  startDeletion: async () => ({ status: 'failed', error: OFF, errorCode: OFF })
}

const Preview = lazyZodSchema(() =>
  z.object({
    email: z.string().min(1),
    blocked: z.boolean(),
    blockerReason: z.enum(['team', 'catch_all']).nullable(),
    teams: z.array(z.object({ name: z.string().nullable(), role: z.enum(['owner', 'member']) }))
  })
)
const Started = lazyZodSchema(() =>
  z.object({ status: z.enum(['deleting', 'started_with_problem']) })
)
const Refused = lazyZodSchema(() => z.object({ error: z.string() }))
/** The refusals that come before anything is deleted; any other answer may hide a deletion. */
const RULED_OUT: readonly (string | undefined)[] = [
  NOT_SENT,
  'blocked',
  'email_mismatch',
  'rate_limited'
]

/** Without a code it reads as "may have been deleted", which a doubt always stays. */
const failed = (code: string | undefined, doubted?: boolean): AccountDeletionStartResult => ({
  status: 'failed',
  error: code ?? NO_ANSWER,
  errorCode: doubted ? undefined : code
})

/** A deletion belongs to the sign-in that started it, from its first request to what it leaves behind. */
export function phoneAccountDeletion(
  service: SignInService,
  store: PhoneAccountStore,
  freshToken: PhoneAccount['freshToken'],
  /** Takes that sign-in, and no other, off the phone. `gone`: the service has ended it already. */
  leave: (signIn: PhoneSession, gone: boolean) => Promise<void>
): Deletion {
  let running: { signIn: PhoneSession; result: Promise<AccountDeletionStartResult> } | null = null

  /** A refusal's code; `NOT_SENT` too when that sign-in is over or has no token that works. */
  async function ask(
    signIn: PhoneSession | null,
    email?: string,
    refused?: string
  ): Promise<Partial<ServiceAnswer> & { code?: string }> {
    const token = await freshToken(refused)
    const { session } = store.current
    const mine = token.status === 'ok' && session && isSameSignIn(session, signIn)
    if (!mine || session.accessToken === refused) {
      return { code: NOT_SENT }
    }
    const { accessToken, refreshToken } = session
    const start = email ? { email, refreshToken } : undefined
    const { status, body } = await service.deletion(accessToken, start)
    const refusal = status !== null && status >= 400 && status < 500
    const code = refusal ? Refused.safeParse(body).data?.error : undefined
    if (status !== 401) {
      return { status, body, code }
    }
    // Refused before anything happened, so once more, but only with a newer token.
    return refused || code === 'invalid_grant'
      ? { code: NOT_SENT }
      : ask(signIn, email, accessToken)
  }

  async function run(signIn: PhoneSession, email: string): Promise<AccountDeletionStartResult> {
    // Stored before it is sent, as the app may be closed while the answer is out.
    await store.change({ session: { ...signIn, maybeDeleted: true } })
    const { status, body, code } = await ask(signIn, email)
    const started = status === 202 && Started.safeParse(body).data
    if (started) {
      await leave(signIn, started.status === 'deleting')
      return started
    }
    const { session } = store.current
    if (session && isSameSignIn(session, signIn) && RULED_OUT.includes(code)) {
      await store.change({ session: { ...session, maybeDeleted: signIn.maybeDeleted } })
    }
    return code === 'blocked' ? { status: 'blocked' } : failed(code, signIn.maybeDeleted)
  }

  return {
    previewDeletion: async () => {
      const { session } = store.current
      const { status, body } = await ask(session)
      const preview = status === 200 && Preview.safeParse(body).data
      const error = session?.maybeDeleted ? NO_ANSWER : NOT_SENT
      return preview ? { status: 'ok', preview } : { status: 'failed', error }
    },
    startDeletion: async (typed) => {
      const { session: signIn } = store.current
      const email = trimTypedEmail(typed)
      if (!signIn || !email || (running && !isSameSignIn(running.signIn, signIn))) {
        return failed(NOT_SENT, signIn?.maybeDeleted)
      }
      const result = running?.result ?? run(signIn, email).finally(() => (running = null))
      running = { signIn, result }
      return result
    }
  }
}

import * as z from 'zod'
import { lazyZodSchema } from '../../../src/shared/schema/lazy-zod-schema'
import type { PhoneAccount } from './phone-account'
import type { PhoneSession } from './phone-account-store'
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

export function phoneAccountDeletion(
  service: SignInService,
  account: Pick<PhoneAccount, 'freshToken' | 'signOut'> & { session: () => PhoneSession | null }
): Deletion {
  /** Null when there is no sign-in to ask with, so nothing was sent. */
  async function ask(email?: string, refusedToken?: string): Promise<ServiceAnswer | null> {
    const token = await account.freshToken(refusedToken)
    const session = account.session()
    if (token.status !== 'ok' || !session) {
      return null
    }
    const { accessToken, refreshToken } = session
    const answer = await service.deletion(accessToken, email ? { email, refreshToken } : undefined)
    // Refused before anything happened, so once more with a newer token if there is one.
    return answer.status === 401 && !refusedToken ? ask(email, accessToken) : answer
  }

  return {
    previewDeletion: async () => {
      const answer = await ask()
      if (!answer || answer.status === 401) {
        return { status: 'reconnect-required' }
      }
      const preview = answer.status === 200 && Preview.safeParse(answer.body).data
      return preview ? { status: 'ok', preview } : { status: 'failed', error: NO_ANSWER }
    },
    startDeletion: async (email) => {
      const answer = await ask(email)
      if (!answer || answer.status === 401) {
        return { status: 'failed', error: NOT_SENT, errorCode: NOT_SENT }
      }
      const started = answer.status === 202 && Started.safeParse(answer.body).data
      if (started) {
        await account.signOut()
        return started
      }
      // A server fault says nothing for sure, whatever its body claims.
      const refused = (answer.status ?? 500) < 500
      const errorCode = refused ? Refused.safeParse(answer.body).data?.error : undefined
      return errorCode === 'blocked'
        ? { status: 'blocked' }
        : { status: 'failed', error: errorCode ?? NO_ANSWER, errorCode }
    }
  }
}

import * as z from 'zod'
import {
  trimTypedEmail,
  type AccountDeletionPreview,
  type AccountDeletionStartResult
} from '../../../src/shared/orca-profiles/account-deletion'
import { normalizeAccountDeletionPreview } from '../../../src/shared/orca-profiles/account-deletion-preview'
import { lazyZodSchema } from '../../../src/shared/schema/lazy-zod-schema'
import type { PhoneAccount } from './phone-account'
import type { PhoneAccountStore, PhoneSession } from './phone-account-store'
import type { ServiceAnswer } from './service-request'
import type { SignInService } from './sign-in-service'

type Deletion = Pick<PhoneAccount, 'previewDeletion' | 'startDeletion'>

const OFF = 'unconfigured'
const NO_ANSWER = 'no_answer'

/** While signing in is off. */
export const noAccountDeletion: Deletion = {
  previewDeletion: async () => ({ status: OFF }),
  startDeletion: async () => ({ status: 'failed', error: OFF, errorCode: OFF })
}

const Started = lazyZodSchema(() =>
  z.object({ status: z.enum(['deleting', 'started_with_problem']) })
)
const Refused = lazyZodSchema(() => z.object({ error: z.string() }))

function previewOf({ status, body }: ServiceAnswer): AccountDeletionPreview | null {
  try {
    return status === 200 ? normalizeAccountDeletionPreview(body) : null
  } catch {
    return null
  }
}

/** Why the service refused; undefined when it gave no answer, which may hide a deletion. */
function refusalOf({ status, body }: ServiceAnswer): string | undefined {
  if (status === 401) {
    return 'reconnect_required'
  }
  if (status === 429) {
    return 'rate_limited'
  }
  return status && status >= 400 && status < 500 ? Refused.safeParse(body).data?.error : undefined
}

/** A deletion belongs to the sign-in that started it, from its first request to the sign-out after it. */
export function phoneAccountDeletion(
  service: SignInService,
  store: PhoneAccountStore,
  freshToken: PhoneAccount['freshToken'],
  /** `gone`: the service has ended the sign-in already. */
  signOut: (gone: boolean) => Promise<void>
): Deletion {
  /** By sign-in, so a double tap sends one. */
  const running = new Map<string, Promise<AccountDeletionStartResult>>()

  /** That sign-in while it is the one on the phone; its key stays while its tokens change. */
  const stillIn = (signIn: string | undefined): PhoneSession | null => {
    const { session } = store.current
    return session?.phoneKey.publicKeyB64 === signIn ? session : null
  }

  async function ask(
    signIn: string | undefined,
    email?: string,
    refused?: string
  ): Promise<ServiceAnswer> {
    const token = await freshToken(refused)
    const session = stillIn(signIn)
    if (token.status !== 'ok' || !session || session.accessToken === refused) {
      return { status: refused ? 401 : null }
    }
    const { accessToken, refreshToken } = session
    const answer = await service.deletion(accessToken, email ? { email, refreshToken } : undefined)
    // Refused before anything happened, so once more with a newer token, unless the proof itself is refused.
    const again =
      answer.status === 401 &&
      !refused &&
      Refused.safeParse(answer.body).data?.error !== 'invalid_grant'
    return again ? ask(signIn, email, accessToken) : answer
  }

  async function run(
    signIn: string,
    email: string,
    onStarted?: () => void
  ): Promise<AccountDeletionStartResult> {
    const answer = await ask(signIn, email)
    const started = answer.status === 202 && Started.safeParse(answer.body).data
    if (started) {
      if (stillIn(signIn)) {
        onStarted?.()
        await signOut(started.status === 'deleting')
      }
      return started
    }
    const code = refusalOf(answer)
    return code === 'blocked'
      ? { status: 'blocked' }
      : { status: 'failed', error: code ?? NO_ANSWER, errorCode: code }
  }

  return {
    previewDeletion: async () => {
      await store.load()
      const answer = await ask(store.current.session?.phoneKey.publicKeyB64)
      const preview = previewOf(answer)
      return preview
        ? { status: 'ok', preview }
        : { status: 'failed', error: refusalOf(answer) ?? NO_ANSWER }
    },
    startDeletion: async (typed, onStarted) => {
      await store.load()
      const signIn = store.current.session?.phoneKey.publicKeyB64
      const email = trimTypedEmail(typed)
      if (!signIn || !email) {
        return { status: 'failed', error: NO_ANSWER }
      }
      const result =
        running.get(signIn) ?? run(signIn, email, onStarted).finally(() => running.delete(signIn))
      running.set(signIn, result)
      return result
    }
  }
}

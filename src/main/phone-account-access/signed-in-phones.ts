// What happens around a phone opened by sign-in: the person is told of it once, and once it is removed
// here, or listed by Orca Cloud as ended, it may no longer open this computer.
import { MAX_REMOVED_SESSIONS } from '../../shared/connector-computer-contract'
import type { AccountPhone } from '../runtime/rpc/server/pairing/device-entry'
import type { AccountPhonesStore } from './account-phones-store'

// The sign-in service tries a failed email again no sooner than this.
const REPORT_AGAIN_MS = 60_000

/** What is still owed after a removal; empty once the phone is signed out of Orca. */
export type RemovedPhoneSignOut = {
  /** The sign-in service has not taken the sign-out yet. */
  stillSignedIn?: true
  /** Nor could that be saved, so it is asked again only until Orca quits. */
  signOutUnsaved?: true
}

export class SignedInPhones {
  // As Orca Cloud last listed them; the ones removed here are in the store.
  private listed: readonly string[] = []
  // When each phone was last reported, on the clock that doesn't step.
  private readonly reportedAt = new Map<string, number>()

  constructor(
    private readonly deps: {
      store: AccountPhonesStore
      signedInAccount: () => string | null
      /** Ends a phone's sign-in at the sign-in service; false when that must be asked again. */
      signOutPhone: (sessionId: string) => Promise<boolean>
      /** Tells the sign-in service a phone opened this computer; true once its email needs no more. */
      reportOpened: (sessionId: string) => Promise<boolean>
      /** Cuts these sign-ins' phones off and removes their pairings. */
      endPhones: (sessionIds: readonly string[]) => void
      /** Removes the pairings of phones opened with any account but this one. */
      forgetPhones: (keptAccount: string | null) => void
    }
  ) {}

  load(): Promise<void> {
    return this.deps.store.load()
  }

  sessionIds(): readonly string[] {
    return [...this.listed, ...this.deps.store.removedSessionIds()]
  }

  /** Signing out or switching account takes the old account's phones off this computer. */
  keepOnly(account: string | null): void {
    this.deps.forgetPhones(account)
  }

  heard(listed: readonly string[]): void {
    // A full list leaves the oldest out. With none heard of before, one may have ended unheard.
    if (
      listed.length === MAX_REMOVED_SESSIONS &&
      !listed.some((sessionId) => this.listed.includes(sessionId))
    ) {
      this.deps.forgetPhones(null)
    }
    this.listed = listed
    // A removal whose cleanup failed is tried again.
    const ended = this.sessionIds()
    if (ended.length > 0) {
      this.deps.endPhones(ended)
    }
  }

  /** Cuts a phone off here at once and for good, then signs it out of Orca. While the sign-in
   *  service has not taken that yet, each register asks again. */
  async remove(phone: AccountPhone): Promise<RemovedPhoneSignOut> {
    const { store } = this.deps
    const written = store.remove(phone)
    this.deps.endPhones([phone.sessionId])
    await written
    await this.signOutRemoved()
    await store.retrySave()
    if (!store.toSignOut(phone.accountId).includes(phone.sessionId)) {
      return {}
    }
    return {
      stillSignedIn: true,
      ...(store.isRemovalSaved(phone.sessionId) ? {} : { signOutUnsaved: true })
    }
  }

  async signOutRemoved(): Promise<void> {
    const { signedInAccount, signOutPhone, store } = this.deps
    void store.retrySave()
    const account = signedInAccount()
    const waiting = account ? store.toSignOut(account) : []
    await Promise.all(
      waiting.map(async (sessionId) => {
        // Asked as another account, "no such sign-in" would prove nothing.
        if ((await signOutPhone(sessionId)) && signedInAccount() === account) {
          await store.signedOut(sessionId)
        }
      })
    )
  }

  /** Whether to show a notice of this phone: once per sign-in, though it may open this computer again. */
  async announceOnce({ sessionId }: AccountPhone): Promise<boolean> {
    const { store } = this.deps
    await store.load()
    const first = !store.wasTold('announced', sessionId)
    if (first) {
      store.noteTold('announced', sessionId)
    }
    return first
  }

  /** The sign-in service emails the person once per phone. Asked when the phone is let in, at most
   *  once a minute, until it says that is done. */
  async letIn({ accountId, sessionId }: AccountPhone): Promise<void> {
    const { reportOpened, signedInAccount, store } = this.deps
    await store.load()
    const now = performance.now()
    if (
      signedInAccount() !== accountId ||
      store.wasTold('emailed', sessionId) ||
      now - (this.reportedAt.get(sessionId) ?? -Infinity) < REPORT_AGAIN_MS
    ) {
      return
    }
    this.reportedAt.set(sessionId, now)
    if (await reportOpened(sessionId)) {
      store.noteTold('emailed', sessionId)
    }
  }
}

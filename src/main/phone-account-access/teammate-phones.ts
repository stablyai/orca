// Teammates' phones let into a shared agent by their own sign-in. The share and the pass decide, never
// this computer's own account or phone switch, and nothing here is the owner's own phones'.
import type { AccountPhone } from '../runtime/rpc/server/pairing/device-entry'
import type { PhonePass, PhonePassVerifier } from './phone-pass-verifier'

export class TeammatePhones {
  // As Orca Cloud last listed them, apart from the owner's, so neither can crowd the other out.
  private ended: readonly string[] = []

  constructor(
    private readonly deps: {
      passes: Pick<PhonePassVerifier, 'verify'>
      /** Cuts these sign-ins' phones off and removes their records. */
      endPhones: (sessionIds: readonly string[]) => void
    }
  ) {}

  /** `ended`: undefined from an older cloud, which says nothing about them. */
  heard(ended: readonly string[] | undefined): void {
    this.ended = ended ?? this.ended
    if (this.ended.length > 0) {
      this.deps.endPhones(this.ended)
    }
  }

  hasEnded(sessionId: string): boolean {
    return this.ended.includes(sessionId)
  }

  /** What a phone's pass proves, or why it doesn't count: `accountId` is the share's. */
  async check(
    phone: Omit<AccountPhone, 'sessionId'> & { sessionId?: string },
    token: string | undefined
  ): Promise<PhonePass | string> {
    const pass = await this.deps.passes.verify(token)
    if (typeof pass === 'string') {
      return pass
    }
    if (pass.accountId !== phone.accountId) {
      return 'not_this_account'
    }
    const { sessionId } = pass
    if (pass.phoneKey !== phone.phoneKey || sessionId !== (phone.sessionId ?? sessionId)) {
      return 'bad_pass'
    }
    return this.hasEnded(sessionId) ? 'phone_removed' : pass
  }
}

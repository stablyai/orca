import type { MobileAccessGrant } from '../../../orca-profiles/mobile-access'

export type MobileAccessAuthority = {
  getMobileAccessPolicy(): { mode: 'unrestricted' | 'requireSignIn' | 'disabled' }
  onMobileAccessPolicyChanged(listener: () => void): () => void
  verifyMobileAccessProof(proof: string, challenge: string): Promise<MobileAccessGrant | null>
}

export type MobileAdmission =
  | { ok: true; mobileHostProof?: string }
  | { ok: false; code: 'mobile_access_required' | 'mobile_access_disabled' }

const SIGN_IN_REQUIRED: MobileAdmission = { ok: false, code: 'mobile_access_required' }
const RECHECK_MS = 60_000

/** Lives for one authenticated phone connection, never for a reusable pairing credential. */
export class MobileSocketAccess {
  private grant: MobileAccessGrant | null = null
  private stopWatching?: () => void
  private expiry?: ReturnType<typeof setTimeout>
  private refresh?: ReturnType<typeof setTimeout>
  private ended = false

  constructor(
    private readonly authority: MobileAccessAuthority,
    private readonly disconnect: () => void
  ) {}

  admit(
    proof: string | undefined,
    transcript: string | null
  ): MobileAdmission | Promise<MobileAdmission> {
    const { mode } = this.authority.getMobileAccessPolicy()
    if (mode === 'disabled') {
      return { ok: false, code: 'mobile_access_disabled' }
    }
    this.stopWatching = this.authority.onMobileAccessPolicyChanged(() => this.revoke())
    if (!proof || !transcript) {
      return mode === 'unrestricted' && !proof ? { ok: true } : SIGN_IN_REQUIRED
    }
    return this.verify(proof, Buffer.from(transcript, 'base64').toString('base64url'))
  }

  private async verify(proof: string, challenge: string): Promise<MobileAdmission> {
    try {
      const grant = await this.authority.verifyMobileAccessProof(proof, challenge)
      if (!grant || this.ended || !grant.mobileHostProof || !this.arm(grant)) {
        return SIGN_IN_REQUIRED
      }
      this.grant = grant
      return { ok: true, mobileHostProof: grant.mobileHostProof }
    } catch {
      return SIGN_IN_REQUIRED
    }
  }

  private arm(grant: MobileAccessGrant): boolean {
    const remaining = grant.expiresAt - Date.now()
    if (!Number.isFinite(remaining) || remaining <= 0) {
      return false
    }
    clearTimeout(this.expiry)
    // A hung refresh must never extend the last cloud-authorized lease.
    this.expiry = setTimeout(() => this.revoke(), remaining)
    this.expiry.unref?.()
    this.refresh = setTimeout(
      () => void this.renew(grant),
      Math.min(RECHECK_MS, (remaining * 2) / 3)
    )
    this.refresh.unref?.()
    return true
  }

  private async renew(grant: MobileAccessGrant): Promise<void> {
    try {
      if ((await grant.revalidate()) && !this.ended && this.arm(grant)) {
        return
      }
    } catch {
      // Lost membership and unverifiable membership both close the session.
    }
    this.revoke()
  }

  check(): boolean {
    // The host may have slept through the expiry timer.
    if (this.grant && Date.now() >= this.grant.expiresAt) {
      this.revoke()
    }
    return !this.ended
  }

  private revoke(): void {
    if (!this.ended) {
      this.dispose()
      this.disconnect()
    }
  }

  dispose(): void {
    this.ended = true
    this.stopWatching?.()
    this.stopWatching = undefined
    clearTimeout(this.expiry)
    clearTimeout(this.refresh)
    this.grant = null
  }
}

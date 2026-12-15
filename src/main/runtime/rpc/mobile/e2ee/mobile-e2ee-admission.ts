import type { WebSocket } from 'ws'
import type { E2EEAuthenticatedDevice } from '../../server/mobile-e2ee-authenticated-device'
import {
  MobileSocketAccess,
  type MobileAccessAuthority,
  type MobileAdmission
} from '../mobile-socket-access'
import {
  authenticateMobileE2EE,
  describeMobileE2EEAuthFailure,
  type DeviceKeyResolution
} from './mobile-e2ee-auth-validation'
import type { DesktopMobileE2EEV2Session } from './mobile-e2ee-v2-desktop-session'

export type DeviceResolvers = {
  mobileAccess?: MobileAccessAuthority
  stillAuthenticated?: (device: E2EEAuthenticatedDevice) => boolean
  resolveAuthenticatedDevice: (token: string) => E2EEAuthenticatedDevice | null
  resolveAuthenticatedDeviceKey?: (deviceId: string) => DeviceKeyResolution<E2EEAuthenticatedDevice>
}

/** Check the server-resolved device scope before recording a pairing or allowing any RPC. */
export class MobileE2EEAdmission {
  private access: MobileSocketAccess | null = null

  constructor(
    private readonly resolvers: DeviceResolvers,
    private readonly ws: WebSocket,
    private readonly sendControl: (frame: unknown) => void,
    private readonly onError: (code: number, reason: string) => void
  ) {}

  authenticate(
    plaintext: string,
    v2Session: DesktopMobileE2EEV2Session | null,
    transport: 'direct' | 'relay',
    accept: (device: E2EEAuthenticatedDevice, capabilities: unknown) => void
  ): void {
    const authentication = authenticateMobileE2EE({
      plaintext,
      v2Session,
      transport,
      resolveDevice: this.resolvers.resolveAuthenticatedDevice,
      resolveDeviceKey: this.resolvers.resolveAuthenticatedDeviceKey
    })
    if (!authentication.ok) {
      const failure = describeMobileE2EEAuthFailure(authentication)
      this.sendControl(failure.sealedError)
      this.onError(4001, failure.closeReason)
      return
    }
    const { device, mobileAccessProof, clientCapabilities } = authentication
    const finish = (decision: MobileAdmission) => {
      if (!decision.ok) {
        this.sendControl({ type: 'e2ee_error', error: { code: decision.code } })
        if (decision.code === 'mobile_access_disabled') {
          this.onError(4403, 'Mobile access disabled')
        } else {
          this.onError(4401, 'Enterprise sign-in required')
        }
        return
      }
      accept(device, clientCapabilities)
      this.sendControl(
        v2Session
          ? {
              type: 'e2ee_authenticated',
              v: 2,
              transcriptHashB64: v2Session.transcriptHashB64,
              ...(decision.mobileHostProof
                ? { mobileAccessVerified: true, mobileHostProof: decision.mobileHostProof }
                : {})
            }
          : { type: 'e2ee_authenticated' }
      )
    }
    if (device.scope !== 'mobile' || !this.resolvers.mobileAccess) {
      finish({ ok: true })
      return
    }
    const access = new MobileSocketAccess(this.resolvers.mobileAccess, () => this.ws.terminate())
    this.access = access
    const decision = access.admit(mobileAccessProof, v2Session?.transcriptHashB64 ?? null)
    if (!(decision instanceof Promise)) {
      finish(decision)
      return
    }
    void decision
      .then((result) => {
        if (this.ws.readyState !== this.ws.OPEN || !access.check()) {
          return
        }
        // A local revoke can race the remote identity check.
        if (!this.resolvers.stillAuthenticated?.(device)) {
          this.onError(4001, 'Unauthorized')
          return
        }
        finish(result)
      })
      .catch(() => this.onError(4401, 'Enterprise sign-in required'))
  }

  check(): boolean {
    return this.access?.check() !== false
  }
  dispose(): void {
    this.access?.dispose()
  }
}

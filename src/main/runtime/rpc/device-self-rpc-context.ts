import type { DeclareOrcaAccountParams } from '../../../shared/remote-runtime/pairing/paired-desktop-account-contract'
import type {
  RegisterDeviceKeyParams,
  RegisterDeviceKeyResult
} from '../../../shared/remote-runtime/pairing/device-key-registration-contract'
import type { MobileDeviceIdentity } from '../../../shared/remote-runtime/pairing/mobile-device-identity-contract'
import type {
  ExchangePairingTicketParams,
  ExchangePairingTicketResult
} from '../../../shared/remote-runtime/pairing/ticket-exchange-contract'

// Bind key rotation to the authenticated socket so callers can re-key only themselves.
export type DeviceSelfRpcContext = {
  registerDeviceKey(params: RegisterDeviceKeyParams): RegisterDeviceKeyResult
  exchangePairingTicket(params: ExchangePairingTicketParams): ExchangePairingTicketResult
  /** A paired desktop's claimed Orca account; ignored for any other device. */
  declareOrcaAccount(
    account: DeclareOrcaAccountParams['account'],
    clientInstanceId?: DeclareOrcaAccountParams['clientInstanceId']
  ): void
  /** A phone's claimed device and app; ignored for any other device. */
  declareMobileIdentity(identity: MobileDeviceIdentity): void
  /** What this connection declared, so desktops sharing one paired row each name their own. */
  orcaAccount(): DeclareOrcaAccountParams['account']
  /** The desktop installation this connection declared, if any. */
  clientInstanceId(): string | undefined
}

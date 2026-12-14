import type { KnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import {
  ACCOUNT_ROSTER_IMPORT_CAPABILITY,
  ACCOUNT_ROSTER_IMPORT_METHOD,
  ACCOUNT_ROSTER_MAX_PAYLOAD_BYTES,
  AccountRosterImportV1ParamsSchema,
  type AccountRosterImportV1Params,
  type AccountRosterImportV1Result
} from '../../../../shared/rpc-contract/accounts/account-roster-import-params'

export type AccountRosterImportRefusalCode =
  | 'selfTarget'
  | 'sharedHost'
  | 'wslHost'
  | 'unsealedTarget'
  | 'pairingChanged'
  | 'unsupportedTarget'
  | 'invalidPayload'

export class AccountRosterImportRefusalError extends Error {
  constructor(
    readonly code: AccountRosterImportRefusalCode,
    message: string
  ) {
    super(message)
  }
}

export type AccountRosterImportTargetGuard = {
  environment: Pick<
    KnownRuntimeEnvironment,
    'id' | 'runtimeId' | 'pairingRevision' | 'source' | 'orcadDeployment' | 'endpoints'
  > & { shared?: boolean }
  expected: { pairingRevision: number; runtimeId: string }
  localRuntimeId: string | null | undefined
  isSharedHost?: boolean
  advertisedCapabilities: readonly string[]
}

const refuse = (code: AccountRosterImportRefusalCode, message: string): never => {
  throw new AccountRosterImportRefusalError(code, message)
}

/** Verify the destination is an owned, sealed, non-WSL paired host with the import capability before reading or sending data. */
export function assertAccountRosterImportTargetAllowed(
  target: AccountRosterImportTargetGuard
): void {
  const { environment, expected, localRuntimeId, isSharedHost, advertisedCapabilities } = target
  if (localRuntimeId && environment.runtimeId && environment.runtimeId === localRuntimeId) {
    refuse('selfTarget', 'Cannot copy saved accounts to this same machine.')
  }
  if (isSharedHost || environment.shared === true) {
    refuse('sharedHost', 'Cannot copy saved accounts to a shared or teammate host.')
  }
  if (environment.orcadDeployment?.kind === 'wsl') {
    refuse('wslHost', 'Cannot copy saved accounts into a WSL guest.')
  }
  if (
    environment.pairingRevision !== expected.pairingRevision ||
    !environment.runtimeId ||
    environment.runtimeId !== expected.runtimeId
  ) {
    refuse(
      'pairingChanged',
      'The target host pairing or identity changed. Reconnect and try again.'
    )
  }
  const hasSealedEndpoint = environment.endpoints.some(
    (ep) =>
      ep.kind === 'websocket' && Boolean(ep.publicKeyB64?.trim()) && Boolean(ep.deviceToken?.trim())
  )
  if (!hasSealedEndpoint) {
    refuse(
      'unsealedTarget',
      'Copying saved accounts requires an owned encrypted paired connection.'
    )
  }
  if (!advertisedCapabilities.includes(ACCOUNT_ROSTER_IMPORT_CAPABILITY)) {
    refuse('unsupportedTarget', 'The target host does not support copying saved accounts yet.')
  }
}

export async function sendAccountRosterImportRequest(args: {
  target: AccountRosterImportTargetGuard
  buildPayload: () => AccountRosterImportV1Params
  sendSealed: (
    method: typeof ACCOUNT_ROSTER_IMPORT_METHOD,
    params: AccountRosterImportV1Params
  ) => Promise<AccountRosterImportV1Result>
}): Promise<AccountRosterImportV1Result> {
  assertAccountRosterImportTargetAllowed(args.target)
  const parsed = AccountRosterImportV1ParamsSchema.safeParse(args.buildPayload())
  if (!parsed.success) {
    throw new AccountRosterImportRefusalError(
      'invalidPayload',
      'The account copy request failed validation.'
    )
  }
  if (Buffer.byteLength(JSON.stringify(parsed.data), 'utf8') > ACCOUNT_ROSTER_MAX_PAYLOAD_BYTES) {
    refuse('invalidPayload', 'The account copy request exceeds the maximum allowed size.')
  }
  return args.sendSealed(ACCOUNT_ROSTER_IMPORT_METHOD, parsed.data)
}

import type { KnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import { sharedHostKey } from '../../../../shared/remote-runtime/pairing/shared-host-keys'
import {
  ACCOUNT_ROSTER_IMPORT_CAPABILITY,
  ACCOUNT_ROSTER_IMPORT_METHOD,
  AccountRosterImportV1ParamsSchema,
  type AccountRosterImportV1Params,
  type AccountRosterImportV1Result
} from '../../../../shared/rpc-contract/accounts/account-roster-import-params'
import { isTeammateViewOwner } from '../../../../shared/workspace/identity/teammate-view-owner-name'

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
    'id' | 'runtimeId' | 'pairingRevision' | 'orcadDeployment' | 'endpoints' | 'preferredEndpointId'
  > & { shared?: boolean }
  expected: { pairingRevision: number; runtimeId: string }
  localRuntimeId: string | null | undefined
  isSharedHost?: boolean
  advertisedCapabilities: readonly string[]
}
const refuse = (code: AccountRosterImportRefusalCode, message: string): never => {
  throw new AccountRosterImportRefusalError(code, message)
}
const isSharedToken = (ep: KnownRuntimeEnvironment['endpoints'][number]) =>
  ep.kind === 'websocket' && ep.deviceToken.startsWith('shared-host:')

/** Verify the destination is an owned, sealed, non-WSL paired host with the import capability before reading or sending data. */
export function assertAccountRosterImportTargetAllowed(
  target: AccountRosterImportTargetGuard
): void {
  const {
    environment: env,
    expected,
    localRuntimeId,
    isSharedHost,
    advertisedCapabilities
  } = target
  const localId = localRuntimeId?.trim()
  if (!localId || (env.runtimeId && env.runtimeId === localId)) {
    refuse('selfTarget', 'Cannot copy saved accounts to this same machine.')
  }
  if (
    isSharedHost ||
    env.shared === true ||
    sharedHostKey(env.id) !== null ||
    isTeammateViewOwner(env.id) ||
    env.endpoints.some(isSharedToken)
  ) {
    refuse('sharedHost', 'Cannot copy saved accounts to a shared or teammate host.')
  }
  if (env.orcadDeployment?.kind === 'wsl') {
    refuse('wslHost', 'Cannot copy saved accounts into a WSL guest.')
  }
  if (
    env.pairingRevision !== expected.pairingRevision ||
    !env.runtimeId ||
    env.runtimeId !== expected.runtimeId
  ) {
    refuse('pairingChanged', 'Target host pairing or identity changed. Reconnect and try again.')
  }
  const preferred = env.preferredEndpointId
    ? env.endpoints.find((ep) => ep.id === env.preferredEndpointId)
    : env.endpoints.length === 1
      ? env.endpoints[0]
      : undefined
  if (
    preferred?.kind !== 'websocket' ||
    !preferred.publicKeyB64?.trim() ||
    !preferred.deviceToken?.trim() ||
    isSharedToken(preferred)
  ) {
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
      'Account copy request failed validation.'
    )
  }
  return args.sendSealed(ACCOUNT_ROSTER_IMPORT_METHOD, parsed.data)
}

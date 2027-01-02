import type {
  OrcaCloudCapabilities,
  OrcaCloudOrgSummary,
  OrcaProfileCloudSummary
} from '#shared/orca-profiles/orca-profiles'

export type OrcaCloudSessionExchangeResponse = {
  accessToken: string
  refreshToken: string
  expiresAt: number
  cloud: OrcaProfileCloudSummary
  organizations?: OrcaCloudOrgSummary[]
  capabilities: OrcaCloudCapabilities
  /** From a refresh that sent this install's machine id, on an auth service that issues it. */
  wakeToken?: OrcaCloudWakeToken
  /** They also said on the sign-in page that they take over these bots here, which are `ownerId`'s. */
  takeOver?: OrcaCloudTakeOver
  /** This computer's key as the request told it. */
  computerKey?: string
}

export type OrcaCloudTakeOver = {
  ownerId: string
  owner: string
  orgId: string
  botIds: string[]
}

/** Opens the invite wake socket only; refused as any other token. */
export type OrcaCloudWakeToken = { token: string; expiresAt: number }

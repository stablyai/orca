import type { OrcaCloudCapabilities } from '../../../shared/orca-profiles/orca-cloud-capabilities'
import { OrcaCloudRequestError } from '../cloud-auth/orca-cloud-request-error'
import type { OrcaCloudAuthConfig } from '../cloud-auth/profile-cloud-auth-config'
import { normalizeCapabilities } from '../cloud-auth/profile-cloud-capabilities'
import type { OrcaCloudSessionExchangeResponse } from '../cloud-session/profile-cloud-session-exchange'
import type { OrcaCloudSession } from '../cloud-session/profile-cloud-session-store'
import {
  readKtIdentityAccount,
  readKtIdentityCapabilities,
  refreshKtIdentityTokens,
  revokeKtIdentityDeviceSession,
  type KtIdentityDeviceTokens
} from './kt-identity-client'

type KtIdentityLinkedCloud = {
  userId: string
  cloudProfileId: string
  activeOrgId?: string
  linkedAt?: number
}

async function loadCapabilities(
  config: OrcaCloudAuthConfig,
  accessToken: string,
  signal?: AbortSignal
): Promise<OrcaCloudCapabilities> {
  if (config.capabilitiesEndpoint === config.profileEndpoint) {
    return { flags: {}, refreshedAt: Date.now() }
  }
  let response: unknown
  try {
    response = await readKtIdentityCapabilities(config, accessToken, signal)
  } catch (error) {
    if (error instanceof OrcaCloudRequestError && error.statusCode < 500) {
      throw error
    }
    console.warn(
      '[orca-account] KT Orca cloud capabilities are unavailable; sharing and relay are disabled.'
    )
    return { flags: {}, refreshedAt: Date.now() }
  }
  const capabilities = normalizeCapabilities(
    response && typeof response === 'object' && 'capabilities' in response
      ? response.capabilities
      : undefined
  )
  return {
    ...capabilities,
    flags: {
      ...capabilities.flags,
      'relay.use':
        capabilities.flags['relay.use'] === true &&
        Boolean(config.relayTokenEndpoint && config.relayDirectorUrl)
    }
  }
}

export async function exchangeFromKtIdentity(
  config: OrcaCloudAuthConfig,
  tokens: KtIdentityDeviceTokens,
  options: {
    currentCloud?: KtIdentityLinkedCloud
    preferredOrgId?: string
    capabilities?: OrcaCloudCapabilities
    signal?: AbortSignal
  } = {}
): Promise<OrcaCloudSessionExchangeResponse> {
  const account = await readKtIdentityAccount(config, tokens.accessToken, options.signal)
  if (
    account.id !== tokens.subject ||
    (options.currentCloud?.userId !== undefined && account.id !== options.currentCloud.userId)
  ) {
    throw new Error('kt_identity_account_changed')
  }
  const cloudProfileId = `kt-identity:${account.id}`
  if (
    options.currentCloud?.cloudProfileId !== undefined &&
    options.currentCloud.cloudProfileId !== cloudProfileId
  ) {
    throw new Error('kt_identity_profile_backend_changed')
  }
  const organizations = account.organizations.map((organization) => ({
    orgId: organization.workspaceId,
    name: organization.workspaceName
  }))
  const requestedOrgId = options.preferredOrgId ?? options.currentCloud?.activeOrgId
  const selected = requestedOrgId
    ? organizations.find((organization) => organization.orgId === requestedOrgId)
    : organizations.length === 1
      ? organizations[0]
      : undefined
  if (requestedOrgId && !selected) {
    throw new Error('You are not a member of that KT workspace. Choose another organization.')
  }
  return {
    provider: 'kt-identity',
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    expiresAt: tokens.expiresAt,
    ...(tokens.refreshExpiresAt ? { refreshExpiresAt: tokens.refreshExpiresAt } : {}),
    deviceSessionId: tokens.deviceSessionId,
    cloud: {
      cloudProfileId,
      userId: account.id,
      email: account.email ?? account.accountNo,
      ...(account.displayName ? { displayName: account.displayName } : {}),
      ...(selected ? { activeOrgId: selected.orgId, activeOrgName: selected.name } : {}),
      linkedAt: options.currentCloud?.linkedAt ?? Date.now()
    },
    organizations,
    capabilities:
      options.capabilities ?? (await loadCapabilities(config, tokens.accessToken, options.signal))
  }
}

function linkedCloud(session: OrcaCloudSession): KtIdentityLinkedCloud {
  if (!session.identity) {
    throw new Error('kt_identity_session_missing_identity')
  }
  return { ...session.identity, activeOrgId: session.activeOrgId }
}

export async function refreshKtIdentitySession(
  config: OrcaCloudAuthConfig,
  session: OrcaCloudSession
): Promise<OrcaCloudSessionExchangeResponse> {
  const tokens = await refreshKtIdentityTokens(config, session.refreshToken)
  return exchangeFromKtIdentity(config, tokens, {
    currentCloud: linkedCloud(session),
    capabilities: session.capabilities
  })
}

export async function refreshKtIdentityCapabilities(
  config: OrcaCloudAuthConfig,
  session: OrcaCloudSession
): Promise<Pick<OrcaCloudSessionExchangeResponse, 'cloud' | 'organizations' | 'capabilities'>> {
  const refreshed = await exchangeFromKtIdentity(
    config,
    {
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
      expiresAt: session.expiresAt,
      deviceSessionId: session.deviceSessionId ?? '',
      subject: session.identity?.userId ?? ''
    },
    { currentCloud: linkedCloud(session) }
  )
  return {
    cloud: refreshed.cloud,
    organizations: refreshed.organizations,
    capabilities: refreshed.capabilities
  }
}

export async function selectKtIdentityOrganization(
  config: OrcaCloudAuthConfig,
  session: OrcaCloudSession,
  orgId: string
): Promise<Pick<OrcaCloudSessionExchangeResponse, 'cloud' | 'organizations' | 'capabilities'>> {
  const selected = await exchangeFromKtIdentity(
    config,
    {
      accessToken: session.accessToken,
      refreshToken: session.refreshToken,
      expiresAt: session.expiresAt,
      deviceSessionId: session.deviceSessionId ?? '',
      subject: session.identity?.userId ?? ''
    },
    {
      currentCloud: linkedCloud(session),
      preferredOrgId: orgId,
      capabilities: session.capabilities
    }
  )
  return {
    cloud: selected.cloud,
    organizations: selected.organizations,
    capabilities: selected.capabilities
  }
}

export async function revokeKtIdentitySession(
  config: OrcaCloudAuthConfig,
  session: OrcaCloudSession
): Promise<void> {
  if (!session.deviceSessionId) {
    throw new Error('KT Identity session is missing its device session id.')
  }
  try {
    await revokeKtIdentityDeviceSession(config, session.accessToken, session.deviceSessionId)
  } catch (error) {
    if (!(error instanceof OrcaCloudRequestError) || error.statusCode !== 401) {
      throw error
    }
    const tokens = await refreshKtIdentityTokens(config, session.refreshToken)
    if (tokens.deviceSessionId !== session.deviceSessionId) {
      throw new Error('KT Identity refreshed a different device session.')
    }
    await revokeKtIdentityDeviceSession(config, tokens.accessToken, session.deviceSessionId)
  }
}

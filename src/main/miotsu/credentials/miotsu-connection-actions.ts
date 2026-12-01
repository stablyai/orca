import type {
  MiotsuCredentialError,
  MiotsuDisconnectResult,
  MiotsuSelectionArgs,
  MiotsuStatusArgs,
  MiotsuStatusResult,
  MiotsuStoredConnection,
  MiotsuVerifyResult
} from '../../../shared/miotsu/miotsu-credential-types'
import { requestMiotsuApi } from './miotsu-api-client'
import { toMiotsuConnectionStatus } from './miotsu-connection-records'
import {
  connectionIdentity,
  connectionKey,
  invalidRequest,
  MIOTSU_REVOKE_PATH,
  MIOTSU_VERIFY_PATH,
  normalizeMiotsuAccount,
  normalizeSelectionOrigin,
  storeFailure,
  verificationOf
} from './miotsu-connection-input'
import type { MiotsuServiceContext } from './miotsu-service-context'

export async function statusMiotsu(
  context: MiotsuServiceContext,
  args: MiotsuStatusArgs = {}
): Promise<MiotsuStatusResult> {
  let account: string | undefined
  try {
    account = args.account === undefined ? undefined : normalizeMiotsuAccount(args.account)
  } catch (error) {
    return { ok: false, error: invalidRequest(error) }
  }
  try {
    const connections = (await context.store.listConnections()).filter(
      (connection) => account === undefined || connection.account === account
    )
    const statuses = await Promise.all(
      connections.map(async (connection) =>
        toMiotsuConnectionStatus(
          connection,
          await context.store.hasToken(connectionKey(connection))
        )
      )
    )
    return {
      ok: true,
      connections: statuses,
      credentialProtection: context.store.protection()
    }
  } catch (error) {
    return { ok: false, error: storeFailure(error) }
  }
}

export async function disconnectMiotsu(
  context: MiotsuServiceContext,
  args: MiotsuSelectionArgs = {}
): Promise<MiotsuDisconnectResult> {
  const target = await resolveTarget(context, args)
  if (!target.ok) {
    return { ok: false, error: target.error, kept: true }
  }
  const key = connectionKey(target.connection)
  let token: string | null
  try {
    token = await context.store.readToken(key)
  } catch (error) {
    return { ok: false, error: storeFailure(error), kept: true }
  }
  if (token === null) {
    try {
      await context.store.deleteConnection(key)
    } catch (error) {
      return { ok: false, error: storeFailure(error), kept: true }
    }
    return { ok: true, revoked: false, connection: connectionIdentity(target.connection) }
  }

  const revoke = await requestMiotsuApi({
    connection: target.connection,
    token,
    path: MIOTSU_REVOKE_PATH,
    method: 'DELETE',
    ...(context.apiTransport === undefined ? {} : { transport: context.apiTransport })
  })
  if (!revoke.ok) {
    return {
      ok: false,
      error: {
        code: 'revocation_failed',
        message: `Miotsu did not revoke the token, so Kairo kept the connection: ${revoke.error.message}`,
        ...(revoke.error.status === undefined ? {} : { status: revoke.error.status }),
        ...(revoke.error.detail === undefined ? {} : { detail: revoke.error.detail })
      },
      kept: true
    }
  }
  try {
    await context.store.deleteToken(key)
    await context.store.deleteConnection(key)
  } catch (error) {
    return { ok: false, error: storeFailure(error), kept: true }
  }
  return { ok: true, revoked: true, connection: connectionIdentity(target.connection) }
}

export async function verifyMiotsu(
  context: MiotsuServiceContext,
  args: MiotsuSelectionArgs = {}
): Promise<MiotsuVerifyResult> {
  const target = await resolveTarget(context, args)
  if (!target.ok) {
    return { ok: false, error: target.error }
  }
  const key = connectionKey(target.connection)
  let token: string | null
  try {
    token = await context.store.readToken(key)
  } catch (error) {
    return { ok: false, error: storeFailure(error) }
  }
  if (token === null) {
    return {
      ok: false,
      error: {
        code: 'credential_missing',
        message: 'Kairo has no saved token for this Miotsu connection. Connect again.'
      }
    }
  }
  const probe = await requestMiotsuApi({
    connection: target.connection,
    token,
    path: MIOTSU_VERIFY_PATH,
    ...(context.apiTransport === undefined ? {} : { transport: context.apiTransport })
  })
  if (!probe.ok) {
    if (probe.error.code === 'reauth_required') {
      await context.store.deleteToken(key).catch(() => undefined)
    }
    return { ok: false, error: probe.error }
  }
  const updated: MiotsuStoredConnection = {
    ...target.connection,
    lastVerifiedAt: new Date(context.now()).toISOString()
  }
  try {
    await context.store.saveConnection(updated)
  } catch (error) {
    return { ok: false, error: storeFailure(error) }
  }
  return { ok: true, verification: verificationOf(updated) }
}

async function resolveTarget(
  context: MiotsuServiceContext,
  args: MiotsuSelectionArgs
): Promise<
  { ok: true; connection: MiotsuStoredConnection } | { ok: false; error: MiotsuCredentialError }
> {
  let account: string | undefined
  let apiOrigin: string | undefined
  try {
    account = args.account === undefined ? undefined : normalizeMiotsuAccount(args.account)
    apiOrigin = args.apiOrigin === undefined ? undefined : normalizeSelectionOrigin(args.apiOrigin)
  } catch (error) {
    return { ok: false, error: invalidRequest(error) }
  }
  let connections: MiotsuStoredConnection[]
  try {
    connections = await context.store.listConnections()
  } catch (error) {
    return { ok: false, error: storeFailure(error) }
  }
  const matches = connections.filter(
    (connection) =>
      (args.installationId === undefined || connection.installationId === args.installationId) &&
      (apiOrigin === undefined || connection.apiOrigin === apiOrigin) &&
      (account === undefined || connection.account === account)
  )
  if (matches.length === 1) {
    return { ok: true, connection: matches[0] }
  }
  if (matches.length === 0) {
    return {
      ok: false,
      error: {
        code: 'connection_not_found',
        message: 'Kairo has no saved Miotsu connection matching that selection.'
      }
    }
  }
  return {
    ok: false,
    error: {
      code: 'ambiguous_connection',
      message:
        'More than one Miotsu connection matches. Name the installation, API origin or account.'
    }
  }
}

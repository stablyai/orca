import { readFile } from 'node:fs/promises'

/** Settings of the credential gateway, read from the environment. Until the rename has been out one
 *  release, a name that is unset falls back to its old relay name, with one deprecation line. */
const LEGACY_NAMES = {
  ORCA_CREDENTIAL_GATEWAY_LISTEN: 'ORCA_MODEL_RELAY_LISTEN',
  ORCA_CREDENTIAL_GATEWAY_TLS_CERT: 'ORCA_MODEL_RELAY_TLS_CERT',
  ORCA_CREDENTIAL_GATEWAY_TLS_KEY: 'ORCA_MODEL_RELAY_TLS_KEY',
  ORCA_CREDENTIAL_GATEWAY_TLS_CLIENT_CA: 'ORCA_MODEL_RELAY_TLS_CLIENT_CA',
  ORCA_CREDENTIAL_GATEWAY_CA: 'ORCA_MODEL_RELAY_CA',
  ORCA_CREDENTIAL_GATEWAY_GIT_ALLOW: 'ORCA_MODEL_RELAY_GIT_ALLOW',
  ORCA_CREDENTIAL_GATEWAY_GIT_MAX_MB: 'ORCA_MODEL_RELAY_GIT_MAX_MB',
  ORCA_CREDENTIAL_GATEWAY_OWNS_REFRESH: 'ORCA_MODEL_RELAY_OWNS_REFRESH',
  ORCA_CREDENTIAL_GATEWAY_FORWARDER_PORT: 'ORCA_RELAY_FORWARDER_PORT',
  ORCA_CREDENTIAL_GATEWAY_CA_SIGN: 'ORCA_RELAY_CA_SIGN',
  ORCA_CREDENTIAL_GATEWAY_CA_SIGN_SUDO: 'ORCA_RELAY_CA_SIGN_SUDO',
  ORCA_CREDENTIAL_GATEWAY_CLIENT_CERT_DAYS: 'ORCA_RELAY_CLIENT_CERT_DAYS'
} as const

export type CredentialGatewayEnvName = keyof typeof LEGACY_NAMES

/** The token a launch's tools present, set in their environment by the coordinator. */
export const CREDENTIAL_GATEWAY_TOKEN_ENV = 'ORCA_CREDENTIAL_GATEWAY_TOKEN'
/** The same token under its old name, for hosts still on a build before the rename. */
export const LEGACY_CREDENTIAL_GATEWAY_TOKEN_ENV = 'ORCA_MODEL_RELAY_TOKEN'

const warned = new Set<string>()

export function credentialGatewayEnv(
  name: CredentialGatewayEnvName,
  env: NodeJS.ProcessEnv = process.env
): string | undefined {
  const value = env[name]
  if (value !== undefined) {
    return value
  }
  const legacy = LEGACY_NAMES[name]
  const old = env[legacy]
  if (old !== undefined && !warned.has(legacy)) {
    warned.add(legacy)
    console.warn(`[credential-gateway] ${legacy} is deprecated, use ${name}`)
  }
  return old
}

/** Paths of the gateway's server certificate, its key and the CA its hosts' client certificates
 *  chain to: all three turn on mutual TLS; none leaves plain HTTP (tailnet only). */
const CREDENTIAL_GATEWAY_TLS_ENV = [
  'ORCA_CREDENTIAL_GATEWAY_TLS_CERT',
  'ORCA_CREDENTIAL_GATEWAY_TLS_KEY',
  'ORCA_CREDENTIAL_GATEWAY_TLS_CLIENT_CA'
] as const

/** Mutual TLS from the environment; throws when only some of the three are set. */
export async function credentialGatewayTls(
  env: NodeJS.ProcessEnv
): Promise<{ cert: Buffer; key: Buffer; clientCa: Buffer } | undefined> {
  const paths = CREDENTIAL_GATEWAY_TLS_ENV.map(
    (name) => credentialGatewayEnv(name, env)?.trim() ?? ''
  )
  if (paths.every((path) => path === '')) {
    return undefined
  }
  if (paths.some((path) => path === '')) {
    throw new Error(
      'The credential gateway needs all of its TLS certificate, key and client CA, or none.'
    )
  }
  const [cert, key, clientCa] = await Promise.all(paths.map((path) => readFile(path)))
  return { cert, key, clientCa }
}

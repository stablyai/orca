import { PROXY_ENVIRONMENT_KEYS } from '#shared/network/network-proxy'

export const SHELL_NETWORK_ENVIRONMENT_KEYS = [
  ...PROXY_ENVIRONMENT_KEYS,
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
  'NODE_EXTRA_CA_CERTS'
]

export function withSignInNetwork(
  inherited: NodeJS.ProcessEnv,
  chatBase: Record<string, string>,
  platform: NodeJS.Platform
): NodeJS.ProcessEnv {
  const normalize = (key: string): string => (platform === 'win32' ? key.toUpperCase() : key)
  const env = { ...inherited }
  for (const key of Object.keys(env)) {
    if (SHELL_NETWORK_ENVIRONMENT_KEYS.includes(normalize(key))) {
      delete env[key]
    }
  }
  for (const [key, value] of Object.entries(chatBase)) {
    const name = normalize(key)
    if (SHELL_NETWORK_ENVIRONMENT_KEYS.includes(name)) {
      env[name] = value
    }
  }
  return env
}

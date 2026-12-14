import process from 'node:process'
import * as tls from 'node:tls'

const CA_CLI_FLAGS = new Set([
  '--use-system-ca',
  '--no-use-system-ca',
  '--use-openssl-ca',
  '--use-bundled-ca'
])

type NodeSystemCaTlsApi = {
  getCACertificates?: (type: 'default' | 'system') => readonly string[]
  setDefaultCACertificates?: (certs: readonly string[]) => void
}

export type EnableNodeSystemCaOptions = {
  env?: NodeJS.ProcessEnv
  execArgv?: readonly string[]
  tlsApi?: NodeSystemCaTlsApi
  warn?: (message: string, error: unknown) => void
}

function isCaCliFlag(token: string): boolean {
  // Node accepts `_` interchangeably with `-` and an `=value` suffix on these flags.
  return CA_CLI_FLAGS.has(token.split('=', 1)[0].replaceAll('_', '-'))
}

function tokenizeNodeOptions(nodeOptions: string): string[] {
  const tokens: string[] = []
  let current = ''
  let inQuotes = false
  let hasToken = false

  for (let i = 0; i < nodeOptions.length; i += 1) {
    const ch = nodeOptions[i]
    if (inQuotes && ch === '\\' && i + 1 < nodeOptions.length) {
      i += 1
      current += nodeOptions[i]
      hasToken = true
      continue
    }
    if (ch === '"') {
      inQuotes = !inQuotes
      hasToken = true
      continue
    }
    if (!inQuotes && /\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current)
        current = ''
        hasToken = false
      }
      continue
    }
    current += ch
    hasToken = true
  }
  if (hasToken) {
    tokens.push(current)
  }
  return tokens
}

function hasExplicitCaFlag(execArgv: readonly string[], nodeOptions: string | undefined): boolean {
  if (execArgv.some(isCaCliFlag)) {
    return true
  }
  if (!nodeOptions) {
    return false
  }
  return tokenizeNodeOptions(nodeOptions).some(isCaCliFlag)
}

/** Merge OS trust-store CAs into Node's default CA list unless opted out or already configured. */
export function enableNodeSystemCaCertificates(options: EnableNodeSystemCaOptions = {}): boolean {
  const env = options.env ?? process.env
  const execArgv = options.execArgv ?? process.execArgv
  const tlsApi: NodeSystemCaTlsApi = options.tlsApi ?? tls
  const warn = options.warn ?? ((message, error) => console.warn(message, error))

  if (env.NODE_USE_SYSTEM_CA === '0' || env.NODE_USE_SYSTEM_CA === '1') {
    return false
  }
  if (hasExplicitCaFlag(execArgv, env.NODE_OPTIONS)) {
    return false
  }
  if (
    typeof tlsApi.getCACertificates !== 'function' ||
    typeof tlsApi.setDefaultCACertificates !== 'function'
  ) {
    return false
  }

  try {
    const defaultCerts = tlsApi.getCACertificates('default')
    if (defaultCerts.length === 0) {
      return false
    }
    const systemCerts = tlsApi.getCACertificates('system')
    if (systemCerts.length === 0) {
      return false
    }
    tlsApi.setDefaultCACertificates(Array.from(new Set([...defaultCerts, ...systemCerts])))
    return true
  } catch (error) {
    warn('[network] Failed to load OS CA certificates into Node TLS defaults', error)
    return false
  }
}

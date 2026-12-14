import { delimiter, isAbsolute } from 'node:path'
import process from 'node:process'
import * as tls from 'node:tls'
import type { Agent as UndiciAgent } from 'undici'

// Matches Node/Bun CA policy and config-file flags (`_` is interchangeable with `-`); a false match only skips.
const CA_POLICY_FLAG_RE =
  /(?:^|[\s"'])--(?:(?:no[-_])?use[-_](?:system|bundled|openssl)[-_]ca|experimental[-_](?:default[-_])?config[-_]file)(?=$|[\s="'])/

type NodeCaCertificateType = 'default' | 'system' | 'bundled' | 'extra'

type NodeTlsWithCaApi = {
  getCACertificates?: (type: NodeCaCertificateType) => readonly string[]
}

let osTrustEnabled = false
let cachedOsTrustCa: Promise<readonly string[] | undefined> | null = null
let nodeOsTrustDispatcherPromise: Promise<UndiciAgent> | null = null
let nodeOsTrustDispatcherCa: readonly string[] | null = null

function hasExplicitCaPolicyFlag(
  env: NodeJS.ProcessEnv,
  execArgv: readonly string[],
  argv: readonly string[]
): boolean {
  const envValues = [
    env.NODE_OPTIONS,
    env.ORCA_NODE_OPTIONS,
    env.ORCA_NODE_CA_OPTIONS,
    env.BUN_OPTIONS
  ]
  if (
    envValues.some((value) => Boolean(value && CA_POLICY_FLAG_RE.test(value.replaceAll('"', ''))))
  ) {
    return true
  }
  return (
    execArgv.some((arg) => CA_POLICY_FLAG_RE.test(arg)) ||
    argv.slice(2).some((arg) => CA_POLICY_FLAG_RE.test(arg))
  )
}

function hasRelativeSslCertEnv(env: NodeJS.ProcessEnv): boolean {
  const certFile = env.SSL_CERT_FILE
  if (certFile && !isAbsolute(certFile)) {
    return true
  }
  const certDir = env.SSL_CERT_DIR
  if (certDir && certDir.split(delimiter).some((entry) => entry.length > 0 && !isAbsolute(entry))) {
    return true
  }
  return false
}

function isSameCertSet(a: readonly string[], b: readonly string[]): boolean {
  const setA = new Set(a)
  const setB = new Set(b)
  if (setA.size !== setB.size) {
    return false
  }
  for (const cert of setA) {
    if (!setB.has(cert)) {
      return false
    }
  }
  return true
}

function resolveOsTrustCa(): readonly string[] | undefined {
  const env = process.env
  if (env.NODE_USE_SYSTEM_CA !== undefined || Boolean(env.NODE_EXTRA_CA_CERTS)) {
    return undefined
  }
  if (hasExplicitCaPolicyFlag(env, process.execArgv, process.argv) || hasRelativeSslCertEnv(env)) {
    return undefined
  }
  const tlsApi = tls as unknown as NodeTlsWithCaApi
  if (typeof tlsApi.getCACertificates !== 'function') {
    return undefined
  }
  try {
    const defaultCerts = tlsApi.getCACertificates('default')
    if (defaultCerts.length === 0) {
      return undefined
    }
    const bundledCerts = tlsApi.getCACertificates('bundled')
    if (!isSameCertSet(defaultCerts, bundledCerts)) {
      return undefined
    }
    const systemCerts = tlsApi.getCACertificates('system')
    if (systemCerts.length === 0) {
      return undefined
    }
    return Array.from(new Set([...defaultCerts, ...systemCerts]))
  } catch (error) {
    console.warn('[network] Failed to load OS CA certificates for Orca HTTPS requests', error)
    return undefined
  }
}

/** Opt Orca's headless HTTP client into per-request OS CA trust; never mutates Node TLS defaults. */
export function enableOsTrustForOrcaRequests(): void {
  osTrustEnabled = true
}

/** Lazily load and memoize the deduplicated default+system CA list for Orca's own HTTPS requests. */
export function getOsTrustCa(): Promise<readonly string[] | undefined> {
  if (!osTrustEnabled) {
    return Promise.resolve(undefined)
  }
  cachedOsTrustCa ??= Promise.resolve(resolveOsTrustCa())
  return cachedOsTrustCa
}

function isHttpsUrl(input: string | URL): boolean {
  if (input instanceof URL) {
    return input.protocol === 'https:'
  }
  try {
    return new URL(input).protocol === 'https:'
  } catch {
    return false
  }
}

type UndiciAgentConstructor = new (options: { connect: { ca: string[] } }) => UndiciAgent

function getNodeOsTrustDispatcher(ca: readonly string[]): Promise<UndiciAgent> {
  if (!nodeOsTrustDispatcherPromise || nodeOsTrustDispatcherCa !== ca) {
    nodeOsTrustDispatcherCa = ca
    // Import Agent directly so bundlers skip undici's optional node:sqlite cache store.
    nodeOsTrustDispatcherPromise = import('undici/lib/dispatcher/agent.js')
      .then((mod: unknown) => {
        const Agent = ((mod as { default?: unknown }).default ?? mod) as UndiciAgentConstructor
        return new Agent({ connect: { ca: [...ca] } })
      })
      .catch((error) => {
        nodeOsTrustDispatcherPromise = null
        nodeOsTrustDispatcherCa = null
        throw error
      })
  }
  return nodeOsTrustDispatcherPromise
}

/** Direct fetch that attaches per-request OS CA trust on HTTPS calls when enabled for orcad. */
export async function directFetchWithOsTrust(
  input: string | URL,
  init?: RequestInit
): Promise<Response> {
  if (!isHttpsUrl(input)) {
    return globalThis.fetch(input, init)
  }
  if (
    init &&
    (('dispatcher' in init && init.dispatcher !== undefined) ||
      ('tls' in init && init.tls !== undefined))
  ) {
    return globalThis.fetch(input, init)
  }
  const ca = await getOsTrustCa()
  if (!ca) {
    return globalThis.fetch(input, init)
  }
  if ('bun' in process.versions) {
    return globalThis.fetch(input, { ...init, tls: { ca: [...ca] } } as RequestInit)
  }
  const dispatcher = await getNodeOsTrustDispatcher(ca)
  return globalThis.fetch(input, { ...init, dispatcher } as RequestInit)
}

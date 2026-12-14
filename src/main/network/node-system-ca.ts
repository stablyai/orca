import { delimiter, isAbsolute } from 'node:path'
import process from 'node:process'
import * as tls from 'node:tls'
import type { Agent as UndiciAgent } from 'undici'

// Keep in sync with src/shared/network/os-ca-policy.ts (zero relative imports so Node 24 can import directly).
const ORCA_OS_CA_POLICY_SET_ENV = 'ORCA_OS_CA_POLICY_SET'
const CA_POLICY_FLAG_RE =
  /(?:^|[\s"'])--(?:(?:no[-_])?use[-_](?:system|bundled|openssl)[-_]ca|experimental[-_](?:default[-_])?config[-_]file)(?=$|[\s="'])/
const UNDICI_GLOBAL_DISPATCHER_SYMBOL = Symbol.for('undici.globalDispatcher.1')

let osTrustEnabled = false
let cachedSystemCerts: readonly string[] | null = null
let systemCertsLoadFailed = false
let cachedMergedCa: readonly string[] | undefined
let nodeOsTrustDispatcherPromise: Promise<UndiciAgent> | null = null
let nodeOsTrustDispatcherCa: readonly string[] | null = null

function hasExplicitCaPolicyFlag(
  env: NodeJS.ProcessEnv,
  execArgv: readonly string[],
  argv: readonly string[]
): boolean {
  if (env[ORCA_OS_CA_POLICY_SET_ENV] === '1') {
    return true
  }
  const envValues = [env.NODE_OPTIONS, env.ORCA_NODE_OPTIONS, env.BUN_OPTIONS]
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

/** True when a preload or app code installed a non-default global fetch dispatcher on Node. */
function hasCustomGlobalDispatcher(): boolean {
  const current: unknown = Reflect.get(globalThis, UNDICI_GLOBAL_DISPATCHER_SYMBOL)
  if (current === undefined || current === null) {
    return false
  }
  if (typeof current !== 'object' || Object.hasOwn(current, 'dispatch')) {
    return true
  }
  if (current.constructor?.name !== 'Agent') {
    return true
  }
  const optionsSymbol = Object.getOwnPropertySymbols(current).find(
    (sym) => sym.description === 'options'
  )
  if (!optionsSymbol) {
    return true
  }
  const opts: unknown = Reflect.get(current, optionsSymbol)
  if (!opts || typeof opts !== 'object') {
    return true
  }
  if (Reflect.get(opts, 'connect') !== undefined || Reflect.get(opts, 'tls') !== undefined) {
    return true
  }
  for (const [key, value] of Object.entries(opts)) {
    if (key !== 'maxOrigins' && key !== 'connect' && key !== 'tls' && value !== undefined) {
      return true
    }
  }
  return false
}

function loadSystemCertsOnce(): readonly string[] | undefined {
  if (systemCertsLoadFailed) {
    return undefined
  }
  if (cachedSystemCerts !== null) {
    return cachedSystemCerts
  }
  try {
    const systemCerts = tls.getCACertificates('system')
    cachedSystemCerts = systemCerts
    return systemCerts
  } catch (error) {
    systemCertsLoadFailed = true
    console.warn('[network] Failed to load OS CA certificates for Orca HTTPS requests', error)
    return undefined
  }
}

function resolveOsTrustCa(): readonly string[] | undefined {
  const env = process.env
  if (env.NODE_USE_SYSTEM_CA !== undefined || Boolean(env.NODE_EXTRA_CA_CERTS)) {
    return undefined
  }
  if (hasExplicitCaPolicyFlag(env, process.execArgv, process.argv) || hasRelativeSslCertEnv(env)) {
    return undefined
  }
  if (typeof tls.getCACertificates !== 'function') {
    return undefined
  }
  let defaultCerts: readonly string[]
  let bundledCerts: readonly string[]
  try {
    defaultCerts = tls.getCACertificates('default')
    if (defaultCerts.length === 0) {
      return undefined
    }
    bundledCerts = tls.getCACertificates('bundled')
  } catch (error) {
    if (!systemCertsLoadFailed) {
      systemCertsLoadFailed = true
      console.warn('[network] Failed to load OS CA certificates for Orca HTTPS requests', error)
    }
    return undefined
  }
  if (!isSameCertSet(defaultCerts, bundledCerts)) {
    return undefined
  }
  const systemCerts = loadSystemCertsOnce()
  if (!systemCerts || systemCerts.length === 0) {
    return undefined
  }
  cachedMergedCa ??= Array.from(new Set([...bundledCerts, ...systemCerts]))
  return cachedMergedCa
}

/** Opt Orca's headless HTTP client into per-request OS CA trust; never mutates Node TLS defaults. */
export function enableOsTrustForOrcaRequests(): void {
  osTrustEnabled = true
}

/** Check policy on every call and return the memoized default+system CA list for Orca's own HTTPS requests. */
export function getOsTrustCa(): Promise<readonly string[] | undefined> {
  if (!osTrustEnabled) {
    return Promise.resolve(undefined)
  }
  return Promise.resolve(resolveOsTrustCa())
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

function getNodeOsTrustDispatcher(ca: readonly string[]): Promise<UndiciAgent> {
  if (!nodeOsTrustDispatcherPromise || nodeOsTrustDispatcherCa !== ca) {
    nodeOsTrustDispatcherCa = ca
    // Import Agent directly so bundlers skip undici's optional node:sqlite cache store.
    nodeOsTrustDispatcherPromise = import('undici/lib/dispatcher/agent.js')
      .then((mod) => {
        const Agent = mod.default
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
  if (!('bun' in process.versions) && hasCustomGlobalDispatcher()) {
    return globalThis.fetch(input, init)
  }
  const ca = await getOsTrustCa()
  if (!ca) {
    return globalThis.fetch(input, init)
  }
  if ('bun' in process.versions) {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Bun's global fetch accepts `tls.ca` on RequestInit at runtime.
    return globalThis.fetch(input, { ...init, tls: { ca: [...ca] } } as RequestInit)
  }
  const dispatcher = await getNodeOsTrustDispatcher(ca)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Node 24's built-in undici fetch accepts an undici Agent `dispatcher` on RequestInit at runtime.
  return globalThis.fetch(input, { ...init, dispatcher } as RequestInit)
}

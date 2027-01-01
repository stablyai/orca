import { X509Certificate } from 'node:crypto'
import { delimiter, isAbsolute } from 'node:path'
import process from 'node:process'
import * as tls from 'node:tls'
import type { Agent as UndiciAgent } from 'undici'

declare const __ORCA_BUN_AOT__: boolean | undefined

// Keep in sync with src/shared/network/os-ca-policy.ts (zero relative imports so Node 24 can import directly).
const ORCA_OS_CA_POLICY_SET_ENV = 'ORCA_OS_CA_POLICY_SET'
const CA_POLICY_FLAG_RE =
  /(?:^|[\s"'])--(?:(?:no[-_])?use[-_](?:system|bundled|openssl)[-_]ca|experimental[-_](?:default[-_])?config[-_]file)(?=$|[\s="'])/
const UNDICI_GLOBAL_DISPATCHER_SYMBOLS = [
  Symbol.for('undici.globalDispatcher.2'),
  Symbol.for('undici.globalDispatcher.1')
] as const

let initialized = false
let enabled = false
let startupGlobalDispatchers: readonly unknown[] = []
let sysCerts: readonly string[] | null = null
let sysFailed = false
let mergedCa: readonly string[] | undefined
let dispatcherP: Promise<UndiciAgent> | null = null
let dispatcherCa: readonly string[] | null = null
let trustContext: { ca: readonly string[]; context: tls.SecureContext | undefined } | null = null

function hasExplicitCaPolicy(env: NodeJS.ProcessEnv): boolean {
  if (
    env.NODE_USE_SYSTEM_CA !== undefined ||
    Boolean(env.NODE_EXTRA_CA_CERTS) ||
    env[ORCA_OS_CA_POLICY_SET_ENV] === '1'
  ) {
    return true
  }
  if (
    [env.NODE_OPTIONS, env.ORCA_NODE_OPTIONS, env.BUN_OPTIONS].some((v) =>
      Boolean(v && CA_POLICY_FLAG_RE.test(v.replaceAll('"', '')))
    )
  ) {
    return true
  }
  if (
    process.execArgv.some((a) => CA_POLICY_FLAG_RE.test(a)) ||
    process.argv.slice(2).some((a) => CA_POLICY_FLAG_RE.test(a))
  ) {
    return true
  }
  const { SSL_CERT_FILE: f, SSL_CERT_DIR: d } = env
  return Boolean(
    (f && !isAbsolute(f)) || (d && d.split(delimiter).some((p) => p && !isAbsolute(p)))
  )
}

function isSameCertSet(a: readonly string[], b: readonly string[]): boolean {
  const s = new Set(b)
  return new Set(a).size === s.size && a.every((c) => s.has(c))
}

type ListedCert = { pem: string; cert: X509Certificate; name: string; issuer: string; id: string }

/** OpenSSL ignores case and repeated spaces when it compares names. */
const comparableName = (name: string): string => name.toLowerCase().replace(/\s+/g, ' ')

function parseCurrentCerts(pems: readonly string[]): ListedCert[] {
  return pems.flatMap((pem) => {
    try {
      const cert = new X509Certificate(pem)
      if (Date.parse(cert.validTo) <= Date.now()) {
        return []
      }
      const name = comparableName(cert.subject)
      const key = cert.publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
      return [{ pem, cert, name, issuer: comparableName(cert.issuer), id: `${name} ${key}` }]
    } catch {
      return []
    }
  })
}

/**
 * Adds the system's roots, and its intermediates that lead to a listed root.
 * OpenSSL may pick any listed certificate of a name, so one without its issuer breaks good chains.
 */
function mergeSystemCerts(bundled: readonly string[], system: readonly string[]): string[] {
  const certs = parseCurrentCerts([...new Set([...bundled, ...system])])
  const roots = certs.filter(({ name, issuer }) => name === issuer)
  const rootIds = new Set(roots.map(({ id }) => id))
  const merged = new Set([...bundled, ...roots.map(({ pem }) => pem)])
  // Another copy of a listed root adds nothing.
  let pending = certs.filter(({ id }) => !rootIds.has(id))
  for (let found = roots; found.length > 0;) {
    const issuers = Map.groupBy(found, ({ name }) => name)
    const byIssuer = Map.groupBy(pending, ({ cert, issuer }) =>
      Boolean(issuers.get(issuer)?.some((candidate) => cert.checkIssued(candidate.cert)))
    )
    found = byIssuer.get(true) ?? []
    pending = byIssuer.get(false) ?? []
    found.forEach(({ pem }) => merged.add(pem))
  }
  return [...merged]
}

function readGlobalDispatchers(): readonly unknown[] {
  return UNDICI_GLOBAL_DISPATCHER_SYMBOLS.map((sym) => Reflect.get(globalThis, sym))
}

function hasCustomGlobalDispatcher(): boolean {
  const current = readGlobalDispatchers()
  return current.some((value, index) => value !== startupGlobalDispatchers[index])
}

function resolveOsTrustCa(): readonly string[] | undefined {
  if (hasExplicitCaPolicy(process.env) || typeof tls.getCACertificates !== 'function') {
    return undefined
  }
  try {
    const defaultCerts = tls.getCACertificates('default')
    if (defaultCerts.length === 0) {
      return undefined
    }
    const bundledCerts = tls.getCACertificates('bundled')
    if (!isSameCertSet(defaultCerts, bundledCerts)) {
      return undefined
    }
    if (sysFailed) {
      return undefined
    }
    sysCerts ??= tls.getCACertificates('system')
    if (sysCerts.length === 0) {
      return undefined
    }
    mergedCa ??= mergeSystemCerts(bundledCerts, sysCerts)
    return mergedCa
  } catch (error) {
    if (!sysFailed) {
      sysFailed = true
      console.warn('[network] Failed to load OS CA certificates', error)
    }
    return undefined
  }
}

/** Opt Orca's headless HTTP client into per-request OS CA trust; never mutates Node TLS defaults. */
export function enableOsTrustForOrcaRequests(): void {
  if (initialized) {
    return
  }
  initialized = true
  if (!('bun' in process.versions)) {
    // Skip process-wide if any global fetch dispatcher is already installed before Orca starts.
    if (readGlobalDispatchers().some((value) => value !== undefined)) {
      return
    }
    // Trigger Node's built-in lazy global dispatcher so later setGlobalDispatcher() calls are detectable by identity.
    // On any throw or rejection from a custom global fetch, fail safe and skip Orca OS trust.
    if (typeof globalThis.fetch === 'function') {
      try {
        void Promise.resolve(globalThis.fetch('data:,')).catch(() => {
          enabled = false
        })
      } catch {
        return
      }
    }
    startupGlobalDispatchers = readGlobalDispatchers()
  }
  enabled = true
}

/** Check policy on every call and return the memoized default+system CA list for Orca's own HTTPS requests. */
export function getOsTrustCa(): Promise<readonly string[] | undefined> {
  return enabled ? Promise.resolve(resolveOsTrustCa()) : Promise.resolve(undefined)
}

/**
 * The same trust for Orca's own secure WebSockets, parsed once; undefined keeps Node's default list.
 * Bun's sockets already trust the system's certificates.
 */
export function getOsTrustSecureContext(): tls.SecureContext | undefined {
  const ca = enabled && !('bun' in process.versions) ? resolveOsTrustCa() : undefined
  if (!ca) {
    return undefined
  }
  if (trustContext?.ca !== ca) {
    let context: tls.SecureContext | undefined
    try {
      context = tls.createSecureContext({ ca: [...ca] })
    } catch (error) {
      console.warn('[network] Failed to use OS CA certificates', error)
    }
    trustContext = { ca, context }
  }
  return trustContext.context
}

function isHttpsUrl(input: string | URL): boolean {
  return input instanceof URL ? input.protocol === 'https:' : /^https:/i.test(input.trim())
}

function getNodeOsTrustDispatcher(ca: readonly string[]): Promise<UndiciAgent> {
  if (typeof __ORCA_BUN_AOT__ !== 'boolean' || !__ORCA_BUN_AOT__) {
    if (!dispatcherP || dispatcherCa !== ca) {
      const previous = dispatcherP
      dispatcherCa = ca
      // Import Agent directly so bundlers skip undici's optional node:sqlite cache store.
      dispatcherP = import('undici/lib/dispatcher/agent.js')
        .then((mod) => new mod.default({ connect: { ca: [...ca] } }))
        .catch((error) => {
          dispatcherP = null
          dispatcherCa = null
          throw error
        })
      if (previous) {
        void previous.then((agent) => agent.close()).catch(() => undefined)
      }
    }
    return dispatcherP
  }
  return Promise.reject(new Error('Node undici dispatcher is unavailable in Bun AOT builds.'))
}

/** Direct fetch that attaches per-request OS CA trust on HTTPS calls when enabled for orcad. */
export async function directFetchWithOsTrust(
  input: string | URL,
  init?: RequestInit,
  beforeSend?: () => void
): Promise<Response> {
  let requestInit = init
  if (
    isHttpsUrl(input) &&
    !(
      init &&
      (('dispatcher' in init && init.dispatcher !== undefined) ||
        ('tls' in init && init.tls !== undefined))
    ) &&
    ('bun' in process.versions || !hasCustomGlobalDispatcher())
  ) {
    const ca = await getOsTrustCa()
    if (ca) {
      const trust =
        'bun' in process.versions
          ? { tls: { ca: [...ca] } }
          : { dispatcher: await getNodeOsTrustDispatcher(ca) }
      requestInit = { ...init, ...trust }
    }
  }
  beforeSend?.()
  return globalThis.fetch(input, requestInit)
}

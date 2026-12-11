import { X509Certificate } from 'node:crypto'
import { isIP } from 'node:net'
import { normalizeProxyCaPath, type NetworkProxySettings } from '../../shared/network/network-proxy'
import {
  buildProxyProbeUrlForHost,
  collectPresentedChain,
  isResolvedProxyMatchingConfigured,
  loadProxyCaBundle,
  normalizeExpectedProxyDirective,
  unbracketHost
} from './proxy-ca-bundle'

export {
  buildProxyProbeUrlForHost,
  collectPresentedChain,
  isResolvedProxyMatchingConfigured,
  loadProxyCaBundle,
  normalizeExpectedProxyDirective
} from './proxy-ca-bundle'
export type { ProxyCaBundle, ProxyCaCertificateNode, ProxyCaLoadResult } from './proxy-ca-bundle'
import type { ProxyCaCertificateNode } from './proxy-ca-bundle'

// Only an untrusted-authority failure can be explained by a TLS-intercepting proxy CA.
const OVERRIDABLE_VERIFICATION_RESULT = 'net::ERR_CERT_AUTHORITY_INVALID'
const VERIFY_TRUST = 0
const VERIFY_USE_CHROMIUM_RESULT = -3
const MAX_CHAIN_DEPTH = 10

type CertificateValidityStatus = 'valid' | 'not-yet-valid' | 'expired' | 'invalid'

function checkValidityWindow(cert: X509Certificate, now: Date): CertificateValidityStatus {
  const from = Date.parse(cert.validFrom)
  const to = Date.parse(cert.validTo)
  if (Number.isNaN(from) || Number.isNaN(to) || from > to) {
    return 'invalid'
  }
  const timestamp = now.getTime()
  if (timestamp < from) {
    return 'not-yet-valid'
  }
  return timestamp > to ? 'expired' : 'valid'
}

function signedBy(cert: X509Certificate, issuer: X509Certificate): boolean {
  try {
    return cert.checkIssued(issuer) && cert.verify(issuer.publicKey)
  } catch {
    return false
  }
}

/**
 * True only when the leaf chains by verified signatures up to a valid CA anchor in `anchors`.
 * Rejects anchors appended without a signature path and rejects presenting an anchor as the leaf.
 */
export function chainIsSignedByProxyCa(
  chainPem: readonly string[],
  anchors: readonly X509Certificate[],
  now: Date = new Date()
): boolean {
  if (!chainPem.length || chainPem.length > MAX_CHAIN_DEPTH || !anchors.length) {
    return false
  }
  let certs: X509Certificate[]
  try {
    certs = chainPem.map((pem) => new X509Certificate(pem))
  } catch {
    return false
  }

  const usable = anchors.filter(
    (anchor) => anchor.ca && checkValidityWindow(anchor, now) === 'valid'
  )
  const leaf = certs[0]
  if (!usable.length || !leaf || checkValidityWindow(leaf, now) !== 'valid') {
    return false
  }
  // A self-signed anchor verifies against itself; never accept it as an end-entity leaf.
  if (usable.some((anchor) => leaf.raw.equals(anchor.raw))) {
    return false
  }

  const visited = new Set<number>([0])
  let current = leaf
  for (let depth = 0; depth < MAX_CHAIN_DEPTH; depth += 1) {
    if (usable.some((anchor) => signedBy(current, anchor))) {
      return true
    }
    let nextIndex = -1
    for (let i = 1; i < certs.length; i += 1) {
      if (visited.has(i)) {
        continue
      }
      const candidate = certs[i]!
      if (
        candidate.ca &&
        checkValidityWindow(candidate, now) === 'valid' &&
        signedBy(current, candidate)
      ) {
        nextIndex = i
        break
      }
    }
    if (nextIndex === -1) {
      return false
    }
    visited.add(nextIndex)
    const next = certs[nextIndex]!
    if (usable.some((anchor) => next.raw.equals(anchor.raw))) {
      return true
    }
    current = next
  }
  return usable.some((anchor) => signedBy(current, anchor))
}

function matchesHost(leaf: X509Certificate, hostname: string): boolean {
  const normalized = unbracketHost(hostname.trim())
  if (!normalized) {
    return false
  }
  try {
    if (isIP(normalized) !== 0) {
      return Boolean(leaf.checkIP(normalized))
    }
    // Match Chromium's SAN requirement: never accept legacy CN-only matches without a DNS SAN.
    return Boolean(leaf.checkHost(normalized, { subject: 'never' }))
  } catch {
    return false
  }
}

export type ProxyCaVerifyReason =
  | 'chromium-accepted'
  | 'not-authority-error'
  | 'not-proxied'
  | 'no-ca-configured'
  | 'leaf-invalid'
  | 'leaf-expired'
  | 'leaf-not-yet-valid'
  | 'hostname-mismatch'
  | 'chain-not-signed-by-ca'
  | 'trusted-by-proxy-ca'

export type ProxyCaVerifyDecision = {
  trusted: boolean
  reason: ProxyCaVerifyReason
}

/** Pure TLS trust policy, testable without an Electron session. */
export function decideProxyCaVerification(args: {
  verificationResult: string
  hostname: string
  chainPem: readonly string[]
  anchors: readonly X509Certificate[]
  usedConfiguredProxy: boolean
  now?: Date
}): ProxyCaVerifyDecision {
  const now = args.now ?? new Date()
  if (args.verificationResult === 'net::OK') {
    return { trusted: false, reason: 'chromium-accepted' }
  }
  if (args.verificationResult !== OVERRIDABLE_VERIFICATION_RESULT) {
    return { trusted: false, reason: 'not-authority-error' }
  }
  if (!args.usedConfiguredProxy) {
    return { trusted: false, reason: 'not-proxied' }
  }
  if (!args.anchors.length) {
    return { trusted: false, reason: 'no-ca-configured' }
  }

  let leaf: X509Certificate
  try {
    leaf = new X509Certificate(args.chainPem[0] ?? '')
  } catch {
    return { trusted: false, reason: 'leaf-invalid' }
  }
  const validity = checkValidityWindow(leaf, now)
  if (validity !== 'valid') {
    const reason =
      validity === 'expired'
        ? 'leaf-expired'
        : validity === 'not-yet-valid'
          ? 'leaf-not-yet-valid'
          : 'leaf-invalid'
    return { trusted: false, reason }
  }
  if (!args.hostname || !matchesHost(leaf, args.hostname)) {
    return { trusted: false, reason: 'hostname-mismatch' }
  }
  if (!chainIsSignedByProxyCa(args.chainPem, args.anchors, now)) {
    return { trusted: false, reason: 'chain-not-signed-by-ca' }
  }
  return { trusted: true, reason: 'trusted-by-proxy-ca' }
}

export type ProxyCaVerifyRequest = {
  hostname: string
  certificate: ProxyCaCertificateNode
  verificationResult: string
}

export type ProxyCaTrustSession = {
  resolveProxy?: (url: string) => Promise<string>
  closeAllConnections?: () => Promise<void>
  setCertificateVerifyProc?: (
    proc: ((request: ProxyCaVerifyRequest, callback: (result: number) => void) => void) | null
  ) => void
}

export type ApplyProxyCaTrustOptions = {
  proxyActive: boolean
  expectedProxy?: string | null
  onDiagnostic?: (message: string) => void
}

export type ApplyProxyCaTrustResult = {
  installed: boolean
  appliedCaKey: string | null
}

export function clearProxyCaTrustFromSession(proxySession: ProxyCaTrustSession): void {
  proxySession.setCertificateVerifyProc?.(null)
}

/**
 * Installs a scoped certificate verify proc on `proxySession` that only trusts certificates
 * chaining to the configured PEM CA bundle for hosts that resolve through the configured proxy.
 */
export async function applyProxyCaTrustToSession(
  proxySession: ProxyCaTrustSession,
  settings: NetworkProxySettings | null | undefined,
  options: ApplyProxyCaTrustOptions
): Promise<ApplyProxyCaTrustResult> {
  if (!proxySession.setCertificateVerifyProc) {
    return { installed: false, appliedCaKey: null }
  }
  if (!options.proxyActive) {
    proxySession.setCertificateVerifyProc(null)
    return { installed: false, appliedCaKey: null }
  }
  const caPath = normalizeProxyCaPath(settings?.httpProxyCaPath)
  if (!caPath.ok || !caPath.value) {
    proxySession.setCertificateVerifyProc(null)
    return { installed: false, appliedCaKey: null }
  }

  const onDiagnostic =
    options.onDiagnostic ?? ((message: string) => console.warn(`[proxy] ${message}`))
  const { bundle, error } = await loadProxyCaBundle(caPath.value)
  if (!bundle) {
    onDiagnostic(error ?? 'Proxy CA bundle could not be loaded.')
    proxySession.setCertificateVerifyProc(null)
    return { installed: false, appliedCaKey: null }
  }

  const expectedDirective = options.expectedProxy
    ? normalizeExpectedProxyDirective(options.expectedProxy)
    : null
  if (options.expectedProxy && !expectedDirective) {
    proxySession.setCertificateVerifyProc(null)
    return { installed: false, appliedCaKey: null }
  }

  proxySession.setCertificateVerifyProc((request, callback) => {
    let answered = false
    const answer = (code: number): void => {
      if (!answered) {
        answered = true
        callback(code)
      }
    }
    if (request.verificationResult !== OVERRIDABLE_VERIFICATION_RESULT) {
      answer(VERIFY_USE_CHROMIUM_RESULT)
      return
    }
    const probeUrl = buildProxyProbeUrlForHost(request.hostname)
    if (!probeUrl || !proxySession.resolveProxy) {
      answer(VERIFY_USE_CHROMIUM_RESULT)
      return
    }
    void proxySession.resolveProxy(probeUrl).then(
      (resolved) => {
        if (!isResolvedProxyMatchingConfigured(resolved, expectedDirective)) {
          answer(VERIFY_USE_CHROMIUM_RESULT)
          return
        }
        const decision = decideProxyCaVerification({
          verificationResult: request.verificationResult,
          hostname: request.hostname,
          chainPem: collectPresentedChain(request.certificate),
          anchors: bundle.anchors,
          usedConfiguredProxy: true
        })
        answer(decision.trusted ? VERIFY_TRUST : VERIFY_USE_CHROMIUM_RESULT)
      },
      () => answer(VERIFY_USE_CHROMIUM_RESULT)
    )
  })

  return { installed: true, appliedCaKey: `${bundle.cacheKey}\0${expectedDirective ?? ''}` }
}

/** Updates or clears CA trust on a session and optionally closes pooled sockets on change. */
export async function syncSessionProxyCaTrust(
  proxySession: ProxyCaTrustSession,
  state: { appliedCaKey: string | null },
  source: 'settings' | 'env' | 'none',
  options: {
    expectedProxy?: string | null
    settings?: NetworkProxySettings
    closeOnChange?: boolean
  } = {}
): Promise<boolean> {
  let nextKey = state.appliedCaKey
  if (source === 'settings' && options.settings !== undefined) {
    const caResult = await applyProxyCaTrustToSession(proxySession, options.settings, {
      proxyActive: true,
      expectedProxy: options.expectedProxy
    })
    nextKey = caResult.appliedCaKey
  } else if (
    source !== 'settings' &&
    (options.settings !== undefined || state.appliedCaKey !== null)
  ) {
    clearProxyCaTrustFromSession(proxySession)
    nextKey = null
  }
  const changed = state.appliedCaKey !== nextKey
  state.appliedCaKey = nextKey
  if (changed && options.closeOnChange) {
    await proxySession.closeAllConnections?.()
  }
  return changed
}

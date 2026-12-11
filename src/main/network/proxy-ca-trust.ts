import { X509Certificate } from 'node:crypto'
import { isIP } from 'node:net'
import { normalizeProxyCaPath, type NetworkProxySettings } from '../../shared/network/network-proxy'
import {
  buildProxyProbeUrlForHost,
  collectBypassRuleProbePorts,
  collectPresentedChain,
  isResolvedProxyMatchingConfigured,
  loadProxyCaBundle,
  normalizeExpectedProxyDirective,
  unbracketHost,
  type ProxyCaCertificateNode
} from './proxy-ca-bundle'
import { checkValidityWindow, findProxyCaSignedPath } from './proxy-ca-chain'
import { checkProxyCaPathPolicy } from './proxy-ca-path-policy'

// Only an untrusted-authority failure can be explained by a TLS-intercepting proxy CA.
const OVERRIDABLE_VERIFICATION_RESULT = 'net::ERR_CERT_AUTHORITY_INVALID'
const VERIFY_TRUST = 0
const VERIFY_USE_CHROMIUM_RESULT = -3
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
  | 'chain-policy-rejected'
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
  const passesPolicy = (path: readonly X509Certificate[]): boolean =>
    checkProxyCaPathPolicy(path) === null
  if (!findProxyCaSignedPath(args.chainPem, args.anchors, now, passesPolicy)) {
    const signed = findProxyCaSignedPath(args.chainPem, args.anchors, now)
    return { trusted: false, reason: signed ? 'chain-policy-rejected' : 'chain-not-signed-by-ca' }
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
  /** A later apply or clear on the same session won the race; callers must not record this result. */
  superseded?: true
}

// Why: applies await the PEM read while clears are synchronous, so an older apply can resume
// after a newer clear. Each apply or clear takes a new generation; a stale apply installs nothing.
const sessionTrustGenerations = new WeakMap<ProxyCaTrustSession, number>()

function nextTrustGeneration(proxySession: ProxyCaTrustSession): number {
  const generation = (sessionTrustGenerations.get(proxySession) ?? 0) + 1
  sessionTrustGenerations.set(proxySession, generation)
  return generation
}

export function clearProxyCaTrustFromSession(proxySession: ProxyCaTrustSession): void {
  nextTrustGeneration(proxySession)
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
  const generation = nextTrustGeneration(proxySession)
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
  if (sessionTrustGenerations.get(proxySession) !== generation) {
    return { installed: false, appliedCaKey: null, superseded: true }
  }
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
  const bypassProbePorts = collectBypassRuleProbePorts(settings?.httpProxyBypassRules)
  if (!bypassProbePorts) {
    onDiagnostic('Proxy CA trust disabled: too many port-specific proxy bypass rules.')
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
    // Why: the verify request has no port, so every port a bypass rule names must also route
    // through the configured proxy; one DIRECT probe means the connection may have bypassed it.
    const probeUrls = [undefined, ...bypassProbePorts].map((port) =>
      buildProxyProbeUrlForHost(request.hostname, port)
    )
    const resolveProxy = proxySession.resolveProxy?.bind(proxySession)
    if (probeUrls.some((url) => !url) || !resolveProxy) {
      answer(VERIFY_USE_CHROMIUM_RESULT)
      return
    }
    void Promise.all(probeUrls.map((url) => resolveProxy(url!))).then(
      (resolvedList) => {
        if (
          !resolvedList.every((resolved) =>
            isResolvedProxyMatchingConfigured(resolved, expectedDirective)
          )
        ) {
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

  return {
    installed: true,
    appliedCaKey: `${bundle.cacheKey}\0${expectedDirective ?? ''}\0${bypassProbePorts.join(',')}`
  }
}

/** Updates or clears CA trust on a session and optionally closes pooled sockets on change. */
export async function syncSessionProxyCaTrust(
  proxySession: ProxyCaTrustSession,
  state: { appliedCaKey: string | null; caCleanupPending?: boolean },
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
    if (caResult.superseded) {
      return false
    }
    nextKey = caResult.appliedCaKey
  } else if (
    source !== 'settings' &&
    (options.settings !== undefined || state.appliedCaKey !== null)
  ) {
    clearProxyCaTrustFromSession(proxySession)
    nextKey = null
  }
  const changed = state.appliedCaKey !== nextKey || state.caCleanupPending === true
  state.appliedCaKey = nextKey
  if (changed) {
    // Why: the key is recorded before sockets close, so a failed close stays pending for the next apply.
    state.caCleanupPending = true
    if (options.closeOnChange) {
      await proxySession.closeAllConnections?.()
      state.caCleanupPending = false
    }
  }
  return changed
}

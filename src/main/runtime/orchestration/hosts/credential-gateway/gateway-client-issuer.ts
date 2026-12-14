import { runProcess } from '@orca/process-host'
import { X509Certificate } from 'node:crypto'
import { access, readFile } from 'node:fs/promises'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import {
  forgetIssuedGatewayCert,
  getIssuedGatewayCert,
  listIssuedGatewayCerts,
  recordIssuedGatewayCert
} from '../../db/hosts/host-gateway-cert-store'
import { readHostLeaseStates } from '../host-lease-states'
import { gatewayUrlFor } from './gateway-host-address'
import { callGatewayClient } from './gateway-host-call'
import { credentialGatewayEnv } from '../../../../credential-gateway/credential-gateway-env'

type IssuerRuntime = Pick<
  OrcaRuntimeService,
  'getOrchestrationDb' | 'resolveOrchestrationWorkerServer' | 'callOrchestrationWorkerServer'
> & { getFederationLeases?: () => unknown }

export type GatewayCertOutcome =
  | { ok: true; notAfter: string; renewed: boolean }
  | { ok: false; reason: string }

const SIGN_TIMEOUT_MS = 30_000
const CALL_TIMEOUT_MS = 15_000

const DEFAULT_SIGNER = '/usr/local/sbin/orca-credential-gateway-ca-sign'
// Where the signer was installed before the rename; used while only that one exists (one release).
const LEGACY_SIGNER = '/usr/local/sbin/orca-relay-ca-sign'

async function defaultSigner(): Promise<string> {
  const installed = (path: string) =>
    access(path).then(
      () => true,
      () => false
    )
  return !(await installed(DEFAULT_SIGNER)) && (await installed(LEGACY_SIGNER))
    ? LEGACY_SIGNER
    : DEFAULT_SIGNER
}

/**
 * The signer command line. By default the root-owned helper runs through `sudo -n` (the CA key is
 * root-only on a VM coordinator); Windows has no sudo, so there it always runs directly.
 * `ORCA_CREDENTIAL_GATEWAY_CA_SIGN_SUDO=0` runs `ORCA_CREDENTIAL_GATEWAY_CA_SIGN` directly:
 * for a coordinator whose helper is itself unprivileged and forwards to a signer that holds the key
 * (a container sidecar), where sudo does not exist. The argv after the program is the same either way.
 */
export function gatewayCaSignCommand(
  environmentId: string,
  days: number,
  env: NodeJS.ProcessEnv = process.env,
  defaultHelper: string = DEFAULT_SIGNER,
  platform: NodeJS.Platform = process.platform
): { program: string; args: string[] } {
  const helper = credentialGatewayEnv('ORCA_CREDENTIAL_GATEWAY_CA_SIGN', env) ?? defaultHelper
  const helperArgs = [environmentId, String(days)]
  return platform === 'win32' ||
    credentialGatewayEnv('ORCA_CREDENTIAL_GATEWAY_CA_SIGN_SUDO', env) === '0'
    ? { program: helper, args: helperArgs }
    : { program: 'sudo', args: ['-n', helper, ...helperArgs] }
}

/** Days a host certificate lives (1-30, default 1): short, so a host that leaves loses it soon. */
function certDays(): number {
  const days = Number(credentialGatewayEnv('ORCA_CREDENTIAL_GATEWAY_CLIENT_CERT_DAYS') ?? 1)
  return Number.isInteger(days) && days >= 1 && days <= 30 ? days : 1
}

/** Signs a host's request with the CA helper, which fixes subject, SAN and usage itself. */
async function signWithHelper(environmentId: string, csrPem: string): Promise<string> {
  const result = await runProcess({
    ...gatewayCaSignCommand(environmentId, certDays(), process.env, await defaultSigner()),
    input: csrPem,
    timeoutMs: SIGN_TIMEOUT_MS,
    maxOutputBytes: 64 * 1024
  })
  if (result.code === 0 && result.stdout.includes('-----BEGIN CERTIFICATE-----')) {
    return result.stdout
  }
  const line = result.stderr
    .trim()
    .split('\n')
    .at(-1)
    ?.replace(/[^\x20-\x7e]/g, '')
    .slice(0, 160)
  const why = result.timedOut ? 'timed out' : line || 'no output'
  throw new Error(`The credential gateway CA helper refused (exit ${result.code}): ${why}`)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

/** Due when there is none for this pairing, or under a third of its lifetime is left. */
function renewalDue(
  issued: ReturnType<typeof getIssuedGatewayCert>,
  fingerprint: string,
  now: number
): boolean {
  if (!issued?.certFingerprint || issued.peerFingerprint !== fingerprint) {
    return true
  }
  const start = Date.parse(issued.notBefore)
  const end = Date.parse(issued.notAfter)
  return !(end > now) || end - now < (end - start) / 3
}

/**
 * Makes sure a host holds a current gateway client certificate (URI SAN orca-host:<environmentId>):
 * the host makes the key and the request, the coordinator's root-owned helper signs it, and the
 * host stores it with the credential gateway's CA and address. Only for hosts with trust above none that have
 * not left; renewed when under a third of its life is left. Nothing secret crosses the wire.
 */
export function ensureGatewayClientCert(
  runtime: IssuerRuntime,
  environmentId: string
): Promise<GatewayCertOutcome> {
  // One exchange per host at a time; a second caller shares it.
  const running = inFlight.get(environmentId)
  if (running) {
    return running
  }
  const step = issueGatewayClientCert(runtime, environmentId, Date.now()).finally(() =>
    inFlight.delete(environmentId)
  )
  inFlight.set(environmentId, step)
  return step
}

const inFlight = new Map<string, Promise<GatewayCertOutcome>>()

async function issueGatewayClientCert(
  runtime: IssuerRuntime,
  environmentId: string,
  now: number
): Promise<GatewayCertOutcome> {
  const db = runtime.getOrchestrationDb()
  const server = await runtime.resolveOrchestrationWorkerServer(environmentId)
  // Every joined host gets an identity: the credential gateway decides by its trust what it may use (§6.8).
  const lease = readHostLeaseStates(runtime).get(environmentId)
  if (lease === 'left' || lease === 'lost') {
    // Not renewed again: the short lifetime ends its access.
    forgetIssuedGatewayCert(db, environmentId)
    return { ok: false, reason: `${server.name} is ${lease}.` }
  }
  const issued = getIssuedGatewayCert(db, environmentId)
  if (!renewalDue(issued, server.peerFingerprint, now)) {
    return { ok: true, notAfter: issued!.notAfter, renewed: false }
  }
  const caPath = credentialGatewayEnv('ORCA_CREDENTIAL_GATEWAY_CA')
  const gatewayUrl = await gatewayUrlFor(
    db,
    environmentId,
    server.peerFingerprint,
    server.peerFingerprint
  )
  if (!caPath || !gatewayUrl) {
    return { ok: false, reason: 'The credential gateway is not configured on this coordinator.' }
  }
  if (!gatewayUrl.startsWith('https://')) {
    return {
      ok: false,
      reason: 'The credential gateway serves no TLS yet; hosts get no certificate for it.'
    }
  }
  const pinned = { expectedEnvironmentPairingRevision: server.pairingRevision }
  const request = await callGatewayClient('csr', (method) =>
    runtime.callOrchestrationWorkerServer(
      environmentId,
      method,
      {},
      CALL_TIMEOUT_MS,
      undefined,
      pinned
    )
  )
  const csrPem = isRecord(request) && typeof request.csrPem === 'string' ? request.csrPem : null
  if (!csrPem) {
    return { ok: false, reason: `${server.name} made no certificate request (an older Orca?).` }
  }
  const certPem = await signWithHelper(environmentId, csrPem)
  const caPem = await readFile(caPath, 'utf8')
  await callGatewayClient('certPut', (method, legacy) =>
    runtime.callOrchestrationWorkerServer(
      environmentId,
      method,
      legacy ? { certPem, caPem, relayUrl: gatewayUrl } : { certPem, caPem, gatewayUrl },
      CALL_TIMEOUT_MS,
      undefined,
      pinned
    )
  )
  const cert = new X509Certificate(certPem)
  recordIssuedGatewayCert(db, {
    environmentId,
    peerFingerprint: server.peerFingerprint,
    certFingerprint: cert.fingerprint256,
    notBefore: new Date(cert.validFrom).toISOString(),
    notAfter: new Date(cert.validTo).toISOString(),
    gatewayUrl
  })
  armGatewayCertRenewal(runtime)
  return { ok: true, notAfter: new Date(cert.validTo).toISOString(), renewed: true }
}

let renewalTimer: ReturnType<typeof setTimeout> | null = null
const RENEW_MIN_MS = 60_000
const RETRY_AFTER_FAILURE_MS = 15 * 60_000
// When renewing a host last failed: it is not tried again sooner than the retry delay.
const failedAt = new Map<string, number>()

/** When a record is next due: a third of its life before the end, or a while after a failure. */
function dueAt(cert: ReturnType<typeof listIssuedGatewayCerts>[number]): number {
  const start = Date.parse(cert.notBefore)
  const end = Date.parse(cert.notAfter)
  const third = cert.certFingerprint ? end - (end - start) / 3 : start
  const failed = failedAt.get(cert.environmentId)
  return failed === undefined ? third : Math.max(third, failed + RETRY_AFTER_FAILURE_MS)
}

/**
 * Renews one record if its host is still paired under the same pairing and seen live; a host gone
 * or re-paired loses its record (nothing renews it again), and an expired one is left to the next
 * grant.
 */
async function renewOne(
  runtime: IssuerRuntime,
  cert: ReturnType<typeof listIssuedGatewayCerts>[number]
): Promise<void> {
  const db = runtime.getOrchestrationDb()
  const server = await runtime
    .resolveOrchestrationWorkerServer(cert.environmentId)
    .catch(() => null)
  if (!server || server.peerFingerprint !== cert.peerFingerprint) {
    forgetIssuedGatewayCert(db, cert.environmentId)
    return
  }
  if (Date.parse(cert.notAfter) <= Date.now()) {
    forgetIssuedGatewayCert(db, cert.environmentId)
    return
  }
  if (readHostLeaseStates(runtime).get(cert.environmentId) !== 'live') {
    failedAt.set(cert.environmentId, Date.now())
    return
  }
  const outcome = await ensureGatewayClientCert(runtime, cert.environmentId).catch(
    (error: unknown) => ({ ok: false as const, reason: String(error) })
  )
  if (outcome.ok) {
    failedAt.delete(cert.environmentId)
  } else {
    failedAt.set(cert.environmentId, Date.now())
    console.warn(
      `[orchestration] Gateway certificate renewal for ${server.name}: ${outcome.reason}`
    )
  }
}

/**
 * Renews issued certificates when a third of their life is left, so a host's agents keep reaching
 * the credential gateway between grants. One timer for the earliest due record; it stops when none is left.
 */
export function armGatewayCertRenewal(runtime: IssuerRuntime): void {
  if (renewalTimer) {
    return
  }
  const issued = listIssuedGatewayCerts(runtime.getOrchestrationDb())
  if (issued.length === 0) {
    return
  }
  const due = Math.min(...issued.map(dueAt))
  renewalTimer = setTimeout(
    () => {
      renewalTimer = null
      const now = Date.now()
      void Promise.all(
        listIssuedGatewayCerts(runtime.getOrchestrationDb())
          .filter((cert) => dueAt(cert) <= now)
          .map((cert) => renewOne(runtime, cert))
      ).finally(() => armGatewayCertRenewal(runtime))
    },
    Math.max(RENEW_MIN_MS, due - Date.now())
  )
  renewalTimer.unref?.()
}

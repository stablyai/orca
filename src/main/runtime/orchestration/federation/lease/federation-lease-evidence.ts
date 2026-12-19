import { runProcess } from '@orca/process-host'
import type { FederationLeaseEvidence } from '../../../../../shared/orchestration/federation/federation-lease-contract'

/** Says whether a silent server is gone for good, from outside Orca (e.g. its Kubernetes pod). */
export type FederationLeaseEvidenceProvider = (server: {
  environmentId: string
  environmentName: string | null
}) => Promise<FederationLeaseEvidence | null>

const EVIDENCE_TIMEOUT_MS = 15_000
const EVIDENCE_MAX_OUTPUT_BYTES = 16_384
const FACT_LIMIT = 16
/** All the command sees of this process: never gateway paths or provider keys. Kubernetes service
 *  variables let kubectl find the API in a pod; the Windows ones let a program start at all. */
const EVIDENCE_ENV = [
  'PATH',
  'HOME',
  'KUBECONFIG',
  'KUBERNETES_SERVICE_HOST',
  'KUBERNETES_SERVICE_PORT',
  'SystemRoot',
  'ComSpec',
  'PATHEXT'
]

function evidenceEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const kept: Record<string, string> = {}
  for (const name of EVIDENCE_ENV) {
    const value = env[name]
    if (value !== undefined) {
      kept[name] = value
    }
  }
  return kept
}

/** ORCA_FEDERATION_EVIDENCE_COMMAND names an executable that gets the server in ORCA_ENVIRONMENT_ID and
 *  ORCA_ENVIRONMENT_NAME and prints {"verdict":"gone"|"present"|"unknown","facts":{...}}. Orca runs no
 *  provider code of its own; without the command a silent server stays suspect until the user says. */
export function commandEvidenceProvider(
  env: NodeJS.ProcessEnv = process.env
): FederationLeaseEvidenceProvider | null {
  const program = env.ORCA_FEDERATION_EVIDENCE_COMMAND?.trim()
  if (!program) {
    return null
  }
  return async (server) => {
    try {
      const result = await runProcess({
        program,
        env: {
          ...evidenceEnv(env),
          ORCA_ENVIRONMENT_ID: server.environmentId,
          ORCA_ENVIRONMENT_NAME: server.environmentName ?? ''
        },
        timeoutMs: EVIDENCE_TIMEOUT_MS,
        maxOutputBytes: EVIDENCE_MAX_OUTPUT_BYTES
      })
      if (result.code !== 0 || result.timedOut) {
        return null
      }
      return parseEvidence(result.stdout, new Date().toISOString())
    } catch {
      return null
    }
  }
}

export function parseEvidence(stdout: string, observedAt: string): FederationLeaseEvidence | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(stdout.trim())
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null || !('verdict' in parsed)) {
    return null
  }
  const verdict = parsed.verdict
  if (verdict !== 'gone' && verdict !== 'present' && verdict !== 'unknown') {
    return null
  }
  const facts: Record<string, string> = {}
  const rawFacts = 'facts' in parsed ? parsed.facts : undefined
  if (typeof rawFacts === 'object' && rawFacts !== null) {
    for (const [key, value] of Object.entries(rawFacts).slice(0, FACT_LIMIT)) {
      if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
        facts[key.slice(0, 64)] = String(value).slice(0, 256)
      }
    }
  }
  return { verdict, ...(Object.keys(facts).length > 0 ? { facts } : {}), observedAt }
}

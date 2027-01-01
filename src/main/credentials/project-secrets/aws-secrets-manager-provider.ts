import { runProcess } from '@orca/process-host'
import { errorMessage } from '#shared/errors/error-message'

export type AwsSecretQuery = {
  secretId: string
  jsonKey?: string
  region?: string
  profile?: string
}

export type AwsSecretFetchFn = (query: Omit<AwsSecretQuery, 'jsonKey'>) => Promise<string>

const AWS_SM_TIMEOUT_MS = 20_000
const SAFE_AWS_ARG_RE = /^[A-Za-z0-9/_+=.@-]+$/
// AWS Secrets Manager ARNs include colons (arn:aws:secretsmanager:region:account:secret:name).
const SAFE_AWS_SECRET_ID_RE = /^[A-Za-z0-9:/_+=.@-]+$/

function assertSafeAwsCliArg(value: string, fieldName: string, pattern = SAFE_AWS_ARG_RE): void {
  if (!value || value.startsWith('-') || !pattern.test(value)) {
    throw new Error(`Invalid AWS ${fieldName}`)
  }
}

async function defaultFetchAwsSecretString(
  query: Omit<AwsSecretQuery, 'jsonKey'>
): Promise<string> {
  assertSafeAwsCliArg(query.secretId, 'secretId', SAFE_AWS_SECRET_ID_RE)
  const args = [
    'secretsmanager',
    'get-secret-value',
    `--secret-id=${query.secretId}`,
    '--query',
    'SecretString',
    '--output',
    'json'
  ]
  if (query.region) {
    assertSafeAwsCliArg(query.region, 'region')
    args.push(`--region=${query.region}`)
  }
  if (query.profile) {
    assertSafeAwsCliArg(query.profile, 'profile')
    args.push(`--profile=${query.profile}`)
  }
  const result = await runProcess({
    program: 'aws',
    args,
    timeoutMs: AWS_SM_TIMEOUT_MS
  })
  if (result.code !== 0) {
    const detail = result.stderr.trim() || `aws cli exited with code ${result.code}`
    throw new Error(`AWS Secrets Manager failed for "${query.secretId}": ${detail}`)
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(result.stdout)
  } catch {
    throw new Error(`AWS secret "${query.secretId}" is not valid JSON for key "SecretString"`)
  }
  if (typeof parsed !== 'string') {
    throw new Error(`AWS secret "${query.secretId}" is missing key "SecretString"`)
  }
  return parsed
}

function extractAwsJsonKey(secretString: string, secretId: string, jsonKey: string): string {
  let parsed: unknown
  try {
    parsed = JSON.parse(secretString)
  } catch {
    throw new Error(`AWS secret "${secretId}" is not valid JSON for key "${jsonKey}"`)
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`AWS secret "${secretId}" JSON root is not an object`)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: parsed is verified non-null non-array object
  const record = parsed as Record<string, unknown>
  if (!(jsonKey in record) || record[jsonKey] === undefined || record[jsonKey] === null) {
    throw new Error(`AWS secret "${secretId}" is missing key "${jsonKey}"`)
  }
  const raw = record[jsonKey]
  return typeof raw === 'string' ? raw : String(raw)
}

/** Resolve one or more AWS Secrets Manager bindings, deduplicating identical secret fetches
 * so multiple JSON keys from the same secret ARN make only a single AWS call. */
export async function resolveAwsSecretsBatch(
  queries: readonly { name: string; query: AwsSecretQuery }[],
  fetchSecretString: AwsSecretFetchFn = defaultFetchAwsSecretString
): Promise<{ resolved: Map<string, string>; errors: Map<string, string> }> {
  const resolved = new Map<string, string>()
  const errors = new Map<string, string>()
  const rawCache = new Map<string, Promise<string>>()

  for (const item of queries) {
    const cacheKey = JSON.stringify([
      item.query.secretId,
      item.query.region ?? '',
      item.query.profile ?? ''
    ])
    let secretPromise = rawCache.get(cacheKey)
    if (!secretPromise) {
      secretPromise = fetchSecretString({
        secretId: item.query.secretId,
        ...(item.query.region ? { region: item.query.region } : {}),
        ...(item.query.profile ? { profile: item.query.profile } : {})
      })
      rawCache.set(cacheKey, secretPromise)
    }
    try {
      const secretString = await secretPromise
      const value = item.query.jsonKey
        ? extractAwsJsonKey(secretString, item.query.secretId, item.query.jsonKey)
        : secretString
      resolved.set(item.name, value)
    } catch (error) {
      errors.set(item.name, errorMessage(error))
    }
  }

  return { resolved, errors }
}

import { randomBytes } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import { cancelUnreadResponseBody } from '../../lib/unread-response-body'
import { cloudSessionFetch } from '../../network/main-session-fetch'
import { createSkillCloudDeadline } from './skill-cloud-deadline'

type SignedPostPolicy = {
  url: string
  fields: Record<string, string>
  expiresAt?: string
}

const DEFAULT_UPLOAD_TIMEOUT_MS = 15 * 60_000

function resolveUploadTimeoutMs(policy: SignedPostPolicy, timeoutMs?: number): number {
  if (timeoutMs !== undefined) {
    return timeoutMs
  }
  if (!policy.expiresAt) {
    return DEFAULT_UPLOAD_TIMEOUT_MS
  }
  const expiresAt = Date.parse(policy.expiresAt)
  if (!Number.isFinite(expiresAt)) {
    throw new Error('skill-cloud-upload-policy-expiry-invalid')
  }
  return Math.max(1, Math.min(DEFAULT_UPLOAD_TIMEOUT_MS, expiresAt - Date.now()))
}

function quoted(value: string): string {
  return value
    .replaceAll('\\', '\\\\')
    .replaceAll('"', '\\"')
    .replaceAll('\r', '')
    .replaceAll('\n', '')
}

function fieldBytes(boundary: string, name: string, value: string): Buffer {
  return Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="${quoted(name)}"\r\n\r\n${value}\r\n`,
    'utf8'
  )
}

export async function uploadSkillPackageToSignedPolicy(input: {
  policy: SignedPostPolicy
  archivePath: string
  expectedBytes: number
  signal?: AbortSignal
  fetcher?: typeof cloudSessionFetch
  /** Runs once the network is ready, just before the request leaves; throwing stops it. */
  beforeSend?: () => void
  timeoutMs?: number
}): Promise<void> {
  const policyUrl = new URL(input.policy.url)
  if (policyUrl.protocol !== 'https:' || policyUrl.username || policyUrl.password) {
    throw new Error('skill-cloud-upload-url-invalid')
  }
  const archive = await stat(input.archivePath)
  if (!archive.isFile() || archive.size !== input.expectedBytes) {
    throw new Error('skill-cloud-upload-source-changed')
  }
  const boundary = `orca-skill-${randomBytes(18).toString('hex')}`
  const fields = Object.entries(input.policy.fields).map(([name, value]) =>
    fieldBytes(boundary, name, value)
  )
  const fileHeader = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="package.tar.gz"\r\nContent-Type: application/vnd.orca.skill+tar+gzip\r\n\r\n`,
    'utf8'
  )
  const ending = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8')
  const deadline = createSkillCloudDeadline({
    signal: input.signal,
    timeoutMs: resolveUploadTimeoutMs(input.policy, input.timeoutMs),
    timeoutMessage: 'skill-cloud-upload-timeout'
  })
  try {
    const archiveBytes = await readFile(input.archivePath, { signal: deadline.signal })
    if (archiveBytes.length !== input.expectedBytes) {
      throw new Error('skill-cloud-upload-source-changed')
    }
    // Byte body (writeSkillTarGzip caps archives at the package limit) so every transport sends Content-Length, never chunked.
    const body = Buffer.concat([...fields, fileHeader, archiveBytes, ending])
    const response = await (input.fetcher ?? cloudSessionFetch)(policyUrl, {
      method: 'POST',
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      body,
      redirect: 'error',
      signal: deadline.signal,
      ...(input.beforeSend ? { beforeSend: input.beforeSend } : {})
    })
    await cancelUnreadResponseBody(response)
    if (!response.ok) {
      throw Object.assign(new Error('skill-cloud-upload-failed'), { statusCode: response.status })
    }
  } finally {
    deadline.cleanup()
  }
}

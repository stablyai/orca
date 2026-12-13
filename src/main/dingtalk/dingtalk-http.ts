// DingTalk OpenAPI error model, response checks and value guards shared by the REST and Stream clients.
// Bad AppKey/AppSecret on the token call, and on the Stream gateway's connections/open.
const CREDENTIAL_REJECTED_CODES = new Set(['invalidClientIdOrSecret', 'authFailed'])
export const TOKEN_REJECTED_CODES = new Set(['InvalidAuthentication'])

export type DingTalkRawRecord = Record<string, unknown>

export type DingTalkApiErrorRecord = {
  at: number
  path: string
  httpStatus: number
  code: string | null
}

export class DingTalkApiError extends Error {
  readonly httpStatus: number
  readonly code: string | null
  readonly path: string

  constructor(options: { httpStatus: number; code: string | null; path: string }) {
    super(
      `DingTalk API error on ${options.path} (HTTP ${options.httpStatus}, code ${options.code ?? 'none'})`
    )
    this.name = 'DingTalkApiError'
    this.httpStatus = options.httpStatus
    this.code = options.code
    this.path = options.path
  }
}

export const isRateLimit = (error: DingTalkApiError): boolean =>
  error.httpStatus === 429 || (error.code?.includes('QpsLimit') ?? false)

/** Network failures, timeouts, 5xx and rate limits; other refusals won't improve on retry. */
export const isDingTalkTransientError = (error: unknown): boolean =>
  !(error instanceof DingTalkApiError) ||
  error.httpStatus >= 500 ||
  error.httpStatus === 408 ||
  isRateLimit(error)

/** DingTalk rejected the Client ID / Client Secret themselves (not a rate limit or disabled Stream). */
export const isDingTalkCredentialError = (error: unknown): boolean =>
  error instanceof DingTalkApiError &&
  ((error.code !== null && CREDENTIAL_REJECTED_CODES.has(error.code)) ||
    // The token call answers bad credentials with 400/401; any other refusal there is theirs too.
    (error.path === '/v1.0/oauth2/accessToken' &&
      (error.httpStatus === 400 || error.httpStatus === 401)))

export const isDingTalkCredentialCode = (code: string | null | undefined): boolean =>
  typeof code === 'string' && CREDENTIAL_REJECTED_CODES.has(code)

export function asDingTalkRecord(value: unknown): DingTalkRawRecord | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrowed to non-null plain object above.
      (value as DingTalkRawRecord)
    : null
}

export const asDingTalkString = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 ? value : undefined

export function tryParseRecord(text: string): DingTalkRawRecord | null {
  try {
    return asDingTalkRecord(JSON.parse(text))
  } catch {
    return null
  }
}

/** A 200 that carries a failure: card deliver's `result[].success === false`, or OAPI's `errcode`. */
export function bodyFailureCode(body: DingTalkRawRecord | null): string | null {
  if (!body) {
    return null
  }
  // batchSend answers 200 and lists the people it did not send to.
  const listed = (key: string): boolean => Array.isArray(body[key]) && body[key].length > 0
  if (listed('flowControlledStaffIdList')) {
    return 'QpsLimit.flowControlled'
  }
  if (listed('invalidStaffIdList') || listed('forbiddenStaffIdList')) {
    return 'invalidStaffIdList'
  }
  if (typeof body.errcode === 'number' && body.errcode !== 0) {
    return String(body.errcode)
  }
  if (body.success === false) {
    return asDingTalkString(body.code) ?? 'success_false'
  }
  const result = body.result
  if (Array.isArray(result)) {
    for (const entry of result) {
      const record = asDingTalkRecord(entry)
      if (record?.success === false) {
        return asDingTalkString(record.errorMsg) ? 'deliver_failed' : 'success_false'
      }
    }
  }
  return null
}

export const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms).unref?.()
  })

/** Only DingTalk's own hosts may receive the robot's access token with a session webhook post. */
export function isDingTalkWebhookUrl(raw: string): boolean {
  try {
    const url = new URL(raw)
    return (
      url.protocol === 'https:' &&
      (url.hostname === 'dingtalk.com' || url.hostname.endsWith('.dingtalk.com'))
    )
  } catch {
    return false
  }
}

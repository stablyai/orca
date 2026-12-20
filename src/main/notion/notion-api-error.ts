export class NotionApiError extends Error {
  constructor(
    message: string,
    readonly status: number | null = null,
    readonly code: string | null = null,
    readonly retryAfterSeconds: number | null = null
  ) {
    super(message)
    this.name = 'NotionApiError'
  }
}

export function toNotionApiError(
  status: number,
  body: unknown,
  retryAfterSeconds: number | null
): NotionApiError {
  const record = body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
  const code = typeof record.code === 'string' ? record.code : null
  let message = typeof record.message === 'string' ? record.message : ''
  if (status === 401) {
    message = 'Notion rejected the integration token. Check it and connect again.'
  } else if (status === 403) {
    message = 'The Notion integration lacks the capability needed for this request.'
  } else if (status === 429) {
    message = 'Notion is rate limiting requests. Try again shortly.'
  } else if (!message) {
    message = `Notion request failed (HTTP ${status}).`
  }
  return new NotionApiError(message, status, code, retryAfterSeconds)
}

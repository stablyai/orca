export class TeamHttpError extends Error {
  readonly status: number
  constructor(status: number, code: string) {
    super(code)
    this.status = status
  }
}
export async function request(
  url: string,
  method: string,
  body?: unknown,
  headers: Record<string, string> = {},
  onSuccess?: (headers: Headers) => void
): Promise<unknown> {
  const response = await fetch(url, {
    method,
    headers: { ...headers, 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(12000)
  })
  if (!response.ok) {
    const problem: unknown = await response.json().catch(() => null)
    const code =
      problem &&
      typeof problem === 'object' &&
      'code' in problem &&
      typeof problem.code === 'string'
        ? problem.code
        : 'TEAM_UNAVAILABLE'
    throw new TeamHttpError(response.status, code)
  }
  onSuccess?.(response.headers)
  return response.json()
}

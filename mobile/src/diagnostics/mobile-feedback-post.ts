const PRODUCTION_ENDPOINT = 'https://orca.dev/v1/feedback'
// A build can point at a capture server on its own machine, so a release build is checked without
// posting to production. Only loopback: no build can send a user's report to another party.
const LOCAL_ENDPOINT = /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?(?:\/|$)/
const override = process.env.EXPO_PUBLIC_ORCA_FEEDBACK_URL ?? ''
// An override that is not loopback sends nowhere: a build meant for a capture server must not reach production.
const FEEDBACK_ENDPOINT =
  override === '' ? PRODUCTION_ENDPOINT : LOCAL_ENDPOINT.test(override) ? override : null
const REFUSED_OVERRIDE: MobileFeedbackPostResult = { ok: false, error: 'request failed' }
const SUBMISSION_TIMEOUT_MS = 10_000

export type MobileFeedbackPost = {
  feedback: string
  submissionType: 'connection_diagnostics' | 'crash'
  appVersion: string
  /** `android` or `ios`; sent as `mobile-<platform>` so the desktop's reports stay apart. */
  platform: string
  osRelease?: string
  arch?: string
}

export type MobileFeedbackPostResult = { ok: true } | { ok: false; error: string }

/** Posts text the caller already redacted and bounded, after an explicit user tap. */
export async function postMobileFeedback(
  post: MobileFeedbackPost,
  fetchImpl: (url: string, init: RequestInit) => Promise<Response> = fetch
): Promise<MobileFeedbackPostResult> {
  if (FEEDBACK_ENDPOINT === null) {
    return REFUSED_OVERRIDE
  }
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), SUBMISSION_TIMEOUT_MS)
  try {
    const response = await fetchImpl(FEEDBACK_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        feedback: post.feedback,
        submissionType: post.submissionType,
        githubLogin: null,
        githubEmail: null,
        appVersion: post.appVersion,
        platform: `mobile-${post.platform}`,
        osRelease: post.osRelease ?? 'unknown',
        arch: post.arch ?? 'unknown'
      }),
      signal: controller.signal
    })
    return response.ok ? { ok: true } : { ok: false, error: `status ${response.status}` }
  } catch (error) {
    return {
      ok: false,
      error: controller.signal.aborted
        ? 'request timed out'
        : error instanceof Error
          ? error.message
          : 'request failed'
    }
  } finally {
    clearTimeout(timeout)
  }
}

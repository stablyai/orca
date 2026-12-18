// A build can name another endpoint, so a release build is checked without posting to production.
const FEEDBACK_ENDPOINT =
  process.env.EXPO_PUBLIC_ORCA_FEEDBACK_URL || 'https://orca.dev/v1/feedback'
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

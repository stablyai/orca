import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { acquire, release } from '../../execution/github-operation-slots'
import { runAsDefaultWslCliUserAct } from '../../../git/command-runner/hosted-cli/default-wsl-cli-fallback'
import { noteRateLimitSpend, rateLimitGuard } from '../../api/rate-limit'
import { isUpstreamStarPromptEnabled } from '../../../../shared/upstream-services'
export const ORCA_REPO = 'stablyai/orca'

// Bound optional star prompts more tightly than user work; failures can fall back to the browser.
const STAR_GH_TIMEOUT_MS = 15_000
const STAR_CHECK_TTL_MS = 10 * 60_000
const STAR_CHECK_FAILURE_TTL_MS = 60_000

let inFlightStarCheck: Promise<boolean | null> | null = null
let cachedStarCheck: { value: boolean | null; expiresAt: number } | null = null
let starCheckGeneration = 0

/** null means the star state could not be determined. */
export function checkOrcaStarred(): Promise<boolean | null> {
  if (!isUpstreamStarPromptEnabled()) {
    return Promise.resolve(null)
  }
  if (cachedStarCheck && cachedStarCheck.expiresAt > Date.now()) {
    return Promise.resolve(cachedStarCheck.value)
  }
  const checkGeneration = starCheckGeneration
  // Independent UI callers share one probe so optional star prompts cannot exhaust GitHub admission.
  inFlightStarCheck ??= runOrcaStarredCheck()
    .then((value) => {
      // Do not let an in-flight read clobber a newer starOrca() mutation.
      if (starCheckGeneration !== checkGeneration) {
        return cachedStarCheck?.value ?? value
      }
      cachedStarCheck = {
        value,
        expiresAt: Date.now() + (value === null ? STAR_CHECK_FAILURE_TTL_MS : STAR_CHECK_TTL_MS)
      }
      return value
    })
    .finally(() => {
      inFlightStarCheck = null
    })
  return inFlightStarCheck
}

async function runOrcaStarredCheck(): Promise<boolean | null> {
  if (rateLimitGuard('core').blocked) {
    return null
  }
  await acquire()
  try {
    const { stdout, stderr } = await ghExecFileAsync(
      ['api', '--include', `user/starred/${ORCA_REPO}`],
      { encoding: 'utf-8', host: 'github.com', timeout: STAR_GH_TIMEOUT_MS }
    )
    noteRateLimitSpend('core', 1)
    const response = `${stdout ?? ''}\n${stderr ?? ''}`
    if (/HTTP\/\S+\s+(?:200|204)\b/.test(response)) {
      return true
    }
    return null
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    // Only a confirmed 404 establishes that the user has not starred.
    if (message.includes('HTTP 404')) {
      noteRateLimitSpend('core', 1)
      return false
    }
    return null
  } finally {
    release()
  }
}

export async function starOrca(): Promise<boolean> {
  if (!isUpstreamStarPromptEnabled()) {
    return false
  }
  await acquire()
  try {
    // Starring is always a click, so it may start the stopped distro its gh lives in (E9).
    await runAsDefaultWslCliUserAct(() =>
      ghExecFileAsync(['api', '-X', 'PUT', `user/starred/${ORCA_REPO}`], {
        encoding: 'utf-8',
        host: 'github.com',
        timeout: STAR_GH_TIMEOUT_MS
      })
    )
    noteRateLimitSpend('core', 1)
    starCheckGeneration += 1
    cachedStarCheck = { value: true, expiresAt: Date.now() + STAR_CHECK_TTL_MS }
    return true
  } catch {
    return false
  } finally {
    release()
  }
}

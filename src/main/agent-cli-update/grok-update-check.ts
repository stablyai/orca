// The release Grok's own update would install here, as Grok's update check names it.

import { homedir } from 'node:os'
import { runProcess } from '@orca/process-host'
import { isValidAppVersion } from '../../shared/app-lifecycle/identity/app-version'

// Grok tries each of its feeds in turn before it answers: 67 s where the first one never replied.
const GROK_CHECK_MAX_MS = 2 * 60_000

function checkAnswer(stdout: string): { latestVersion?: unknown; error?: unknown } | null {
  for (const line of stdout.split(/\r?\n/).toReversed()) {
    const text = line.trim()
    if (text.startsWith('{')) {
      try {
        return JSON.parse(text)
      } catch {
        // Not the answer line.
      }
    }
  }
  return null
}

/**
 * Asks the installed Grok, in the environment its update runs in. Grok picks the feed from how it
 * was installed and its channel, mirror and version settings, so no copy of those rules can drift.
 */
export async function grokUpdateCheckVersion(
  program: string,
  env: Readonly<Record<string, string | undefined>> | undefined
): Promise<string> {
  const result = await runProcess(
    {
      program,
      args: ['update', '--check', '--json'],
      cwd: homedir(),
      ...(env ? { env: { ...env } } : {}),
      timeoutMs: GROK_CHECK_MAX_MS,
      maxOutputBytes: 64 * 1024,
      terminationBarrier: true
    },
    // The answer is the last line.
    'tail'
  )
  const answer = checkAnswer(result.stdout)
  const latest = answer?.latestVersion
  if (typeof latest === 'string' && isValidAppVersion(latest)) {
    return latest
  }
  const said = (
    typeof answer?.error === 'string' ? answer.error : `${result.stderr}\n${result.stdout}`
  )
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, 300)
  throw new Error(
    said || (result.timedOut ? 'the check timed out' : `the check exited ${result.code}`)
  )
}

// The release Grok's own update would install here, as Grok's update check names it.

import { homedir } from 'node:os'
import { runProcess } from '@orca/process-host'
import { isValidAppVersion } from '../../shared/app-lifecycle/identity/app-version'
import { waitForPromiseWithSignal } from '../../shared/concurrency/abort-signal-reason'
import {
  createAgentCliCachedLookup,
  type AgentCliCachedLookup,
  type AgentCliLookupResult
} from './agent-cli-cached-lookup'

type Env = Readonly<Record<string, string | undefined>>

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
async function grokUpdateCheckVersion(program: string, env: Env | undefined): Promise<string> {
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

type GrokCheck = {
  installed: string
  env: Env | undefined
  lookup: AgentCliCachedLookup<string>
  asking: boolean
  /** A check already stopped waiting for the answer being asked for. */
  outwaited: boolean
}

// One per Grok found: a newly installed build replaces the previous build's answer.
const checks = new Map<string, GrokCheck>()

export function invalidateGrokUpdateChecks(): void {
  for (const check of checks.values()) {
    check.lookup.invalidate()
  }
}

/** Asked at most hourly. `afterUpdate` takes only an answer asked for since: one from before can fail a good update. */
export async function grokUpdateCheckRelease(
  source: { program: string; installed: string; env?: Env },
  afterUpdate: boolean,
  waitMs: number
): Promise<AgentCliLookupResult<string>> {
  let check = checks.get(source.program)
  // Each build answers by its own rules, and a channel switch installs another build.
  if (check?.installed !== source.installed) {
    const created: GrokCheck = {
      installed: source.installed,
      env: source.env,
      asking: false,
      outwaited: false,
      lookup: createAgentCliCachedLookup(`Grok update check ${source.program}`, () => {
        created.asking = true
        return grokUpdateCheckVersion(source.program, created.env).finally(() => {
          created.asking = false
          created.outwaited = false
        })
      })
    }
    check = created
    checks.set(source.program, check)
  }
  const asked = check
  asked.env = source.env
  if (afterUpdate) {
    asked.lookup.invalidate()
  } else if (asked.outwaited) {
    return { value: asked.lookup.last(), fresh: false }
  }
  // Grok can take a minute to give up on a feed: this check moves on and a later one reads the answer.
  const answer = await waitForPromiseWithSignal(
    asked.lookup.withFreshness(),
    AbortSignal.timeout(waitMs)
  ).catch(() => {
    asked.outwaited = asked.asking
    return { value: asked.lookup.last(), fresh: false }
  })
  return afterUpdate && !answer.fresh ? { value: null, fresh: false } : answer
}

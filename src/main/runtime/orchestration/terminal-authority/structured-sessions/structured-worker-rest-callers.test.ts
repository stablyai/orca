// A tripwire, not a proof of completeness: a new direct caller of a process verdict must decide
// whether it reads the process (exit proof, unchanged) or the worker (asleep overlay), and be added
// here. Each overlay site must keep its process verdict and say sleeping beside it.

import { readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = join(__dirname, '../../../../../..')
const PROCESS_VERDICT =
  /\b(observeStructuredSession|inspectTerminalProcessIncarnationLiveness|structuredSessionCloseSettled|chatWorkerRunLiveness)\(/

/** Read the process verdict and keep it: exit proof for close, release, teardown and stop. */
const PROCESS_READERS = [
  'src/main/runtime/agent-session/lifecycle/structured-agent-session-close.ts',
  'src/main/runtime/orchestration/legacy-remote/federation-attachment-observation.ts',
  'src/main/runtime/orchestration/terminal-authority/release/stopped-worker-terminal-release.ts',
  'src/main/runtime/orchestration/terminal-authority/structured-sessions/structured-worker-authority.ts',
  'src/main/runtime/orchestration/workers/turn-stops/chat-worker-runtime-events.ts',
  'src/main/runtime/rpc/methods/orchestration/worker/follow-up/worker-follow-up-choice.ts',
  'src/main/runtime/rpc/methods/orchestration/worker/release/worker-release-proven-exit.ts',
  'src/main/runtime/terminal/driver/terminal-driver-resources.ts',
  'src/main/runtime/terminal/layout/terminal-resize-listeners.ts',
  'src/main/runtime/workspaces/removal/structured-session-worktree-teardown.ts'
]

/** Read the process verdict, then say asleep beside it for a held worker at rest. */
const OVERLAY_SITES = [
  'src/main/runtime/orchestration/mailbox/structured-pointer/restored-mail-rested-wake.ts',
  'src/main/runtime/orchestration/terminal-authority/structured-sessions/structured-worker-terminal-read.ts',
  'src/main/runtime/rpc/methods/orchestration/worker/observation/session-worker-observation.ts',
  'src/main/runtime/workspaces/references/runtime-reference-agents.ts'
]

function sources(dir: string): string[] {
  return readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' })
    .filter(
      (file) => file.endsWith('.ts') && !file.endsWith('.test.ts') && !file.includes('test-fixture')
    )
    .map((file) =>
      relative(ROOT, join(ROOT, dir, file))
        .split('\\')
        .join('/')
    )
}

describe('who reads a structured session process verdict', () => {
  it('is a known process reader or a known overlay site', () => {
    const callers = [...sources('src/main'), ...sources('src/shared')]
      .filter((file) => PROCESS_VERDICT.test(readFileSync(join(ROOT, file), 'utf8')))
      .sort()
    expect(callers).toEqual([...PROCESS_READERS, ...OVERLAY_SITES].sort())
  })

  it('says asleep beside the process verdict at every overlay site, never in its place', () => {
    for (const file of OVERLAY_SITES) {
      const text = readFileSync(join(ROOT, file), 'utf8')
      expect(text, file).toMatch(/[Aa]sleep|RestValid|WakeEligible/)
    }
  })
})

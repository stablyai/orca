// A watch-pr wait made again from the run its last wait started: Orca Cloud tells the new wait the
// pull request's current state again under the key it was first sent with. The run's prompt prints
// the command that watches again with --heard; a wait made with it skips exactly that state. Events
// are shaped as the connector sends them; the pull requests are the ones that repeated live.
import { closeTestStores, createStore, testState } from '../persistence/persistence-test-harness'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  EVENT_ONLY_SCHEDULE,
  type AutomationRunEvent
} from '../../shared/automation-event-triggers'
import type { Automation } from '../../shared/automations/automation-definition'
import { AutomationOnceParam } from '../../shared/rpc-contract/automation-bot-params'
import { parseHeardToken } from '../../shared/automation-wait-heard'
import { takingAutomation } from './automation-trigger-runs'
import { watchAgainLine } from './automation-wait-rearm'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (plaintext: string) => Buffer.from(`encrypted:${plaintext}`, 'utf-8'),
    decryptString: (ciphertext: Buffer) => ciphertext.toString('utf-8').slice('encrypted:'.length)
  }
}))

const NOW = Date.parse('2026-12-05T18:11:25Z')
const HEAD_A = 'a'.repeat(40)
const HEAD_B = 'b'.repeat(40)

/** The connector's ci_finished: once per result on a head, keyed by its generation. */
function ciFinished(pr: string, head: string, gen: number, result: 'passed' | 'failed') {
  const text =
    result === 'passed'
      ? `All 12 checks passed on ${head.slice(0, 7)}. Mergeable: yes.`
      : `CI finished on ${head.slice(0, 7)}: 1 of 12 did not pass: lint (failure). Mergeable: yes.`
  return prEvent(pr, 'ci_finished', `ci-finished:777:${head}:${gen}`, `${text} [result=${result}]`)
}

/** The connector's pr_conflicted: once per conflict, a new one after a push that still conflicts. */
function prConflicted(pr: string, gen: number) {
  const key = `pr-conflicted:777:${pr.split('#')[1]}:${gen}`
  return prEvent(pr, 'pr_conflicted', key, 'Conflicts with main.')
}

function prEvent(
  pr: string,
  event: 'ci_finished' | 'pr_conflicted' | 'review' | 'pr_merged',
  key: string,
  text: string
): AutomationRunEvent {
  // After any wait here is made, so only what it was made knowing can refuse it.
  return {
    triggerId: event,
    source: 'github',
    event,
    key,
    subject: pr,
    occurredAt: NOW + 60_000,
    text
  }
}

/** The --heard token in the line a run's prompt ends with; undefined when it prints none. */
function tokenIn(line: string | null): string | undefined {
  return /--heard (\S+)`/.exec(line ?? '')?.[1]
}

describe('a pull request watch made again with --heard', () => {
  let store: Awaited<ReturnType<typeof createStore>>

  beforeEach(async () => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-wait-heard-test-'))
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    store = await createStore()
    store.addRepo({ id: 'r1', path: '/repo', displayName: 'test', badgeColor: '#fff', addedAt: 1 })
  })

  afterEach(async () => {
    await closeTestStores()
    vi.useRealTimers()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  /** `automations watch-pr <pr> --bot b1 [--heard <token>]`, its once as the CLI sends it. */
  function watchPr(pr: string, token?: string): Automation {
    const heard = token === undefined ? undefined : parseHeardToken(token)
    expect(heard).not.toBeNull()
    const once = { by: NOW + 3 * 60 * 60 * 1000, ...(heard ? { heard } : {}) }
    return store.createAutomation({
      name: `PR ${pr}`,
      prompt: 'Read the PR fresh.',
      agentId: 'claude',
      projectId: 'r1',
      workspaceMode: 'existing',
      workspaceId: 'r1::wt1',
      timezone: 'UTC',
      ...EVENT_ONLY_SCHEDULE,
      bot: { botId: 'b1', runsIn: 'chat', resultsTo: 'chat' },
      on: (['ci_finished', 'pr_conflicted', 'review', 'pr_merged'] as const).map((event) => ({
        id: event,
        source: 'github',
        event,
        subject: pr
      })),
      once
    })
  }

  /** Each event wakes the wait or doesn't. */
  function wakes(wait: Automation, events: AutomationRunEvent[]): boolean[] {
    return events.map((event) => takingAutomation(store, wait.id, event)?.id === wait.id)
  }

  /** The wait woke on `event`; its run watches again as its prompt says. */
  function watchAgain(pr: string, wait: Automation, event: AutomationRunEvent | undefined) {
    return watchPr(pr, tokenIn(watchAgainLine(wait, event)))
  }

  it('the same CI result sent again after it watches again starts nothing', () => {
    const PR = 'stablyai/orca#54160'
    const passed = ciFinished(PR, HEAD_A, 1, 'passed')
    const first = watchPr(PR)
    expect(wakes(first, [passed])).toEqual([true])
    const next = watchAgain(PR, first, passed)
    expect(wakes(next, [passed])).toEqual([false])
    // A new head, a new result on the same head, a review and a merge still wake it.
    expect(
      wakes(next, [
        ciFinished(PR, HEAD_B, 2, 'passed'),
        ciFinished(PR, HEAD_A, 2, 'failed'),
        prEvent(PR, 'review', 'review-1', 'Approved.'),
        prEvent(PR, 'pr_merged', 'pr-merged:777:54160', 'Merged.')
      ])
    ).toEqual([true, true, true, true])
  })

  it('the same conflict sent again starts nothing; a new conflict after a push does', () => {
    const PR = 'stablyai/orca#54050'
    const conflicted = prConflicted(PR, 1)
    const next = watchAgain(PR, watchPr(PR), conflicted)
    expect(wakes(next, [conflicted, prConflicted(PR, 2)])).toEqual([false, true])
  })

  it('pass, fail, pass again and a returning head each wake once', () => {
    const PR = 'stablyai/orca#54160'
    let wait = watchPr(PR)
    let last: AutomationRunEvent | undefined
    const told: boolean[] = []
    for (const event of [
      ciFinished(PR, HEAD_A, 1, 'passed'),
      ciFinished(PR, HEAD_A, 2, 'failed'),
      ciFinished(PR, HEAD_A, 3, 'passed'),
      ciFinished(PR, HEAD_B, 4, 'failed'),
      ciFinished(PR, HEAD_A, 5, 'passed')
    ]) {
      // The state its last run woke on is sent again first; then the new one.
      told.push(...wakes(wait, [...(last ? [last] : []), event]))
      wait = watchAgain(PR, wait, event)
      last = event
    }
    expect(told).toEqual([true, false, true, false, true, false, true, false, true])
    // The same key with another result is new state, and so is a return to its earlier result.
    const again: boolean[] = []
    for (const result of ['failed', 'passed', 'failed'] as const) {
      const event = ciFinished(PR, HEAD_A, 5, result)
      again.push(...wakes(wait, [event]))
      wait = watchAgain(PR, wait, event)
    }
    expect(again).toEqual([true, true, true])
  })

  it('a deadline or review run prints what its wait was made knowing', () => {
    const PR = 'stablyai/orca#54050'
    const passed = ciFinished(PR, HEAD_A, 1, 'passed')
    const conflicted = prConflicted(PR, 1)
    const second = watchAgain(PR, watchPr(PR), passed)
    const third = watchAgain(PR, second, conflicted)
    const afterDeadline = watchAgain(PR, third, undefined)
    const afterReview = watchAgain(PR, afterDeadline, prEvent(PR, 'review', 'r-1', 'Looks off.'))
    expect(wakes(afterReview, [passed, conflicted, prConflicted(PR, 2)])).toEqual([
      false,
      false,
      true
    ])
  })

  it('without --heard it hears everything, and a run with nothing to declare prints nothing', () => {
    const PR = 'stablyai/orca#54160'
    const passed = ciFinished(PR, HEAD_A, 1, 'passed')
    const first = watchPr(PR)
    expect(first.once?.heard).toBeUndefined()
    expect(watchAgainLine(first, undefined)).toBeNull()
    expect(watchAgainLine(first, prEvent(PR, 'review', 'r-1', 'Nice.'))).toBeNull()
    expect(wakes(watchPr(PR), [passed])).toEqual([true])
  })

  it('watches again the pull request its event came from, else the one it follows', () => {
    const one = watchPr('stablyai/orca#54050')
    const wait = { ...one, on: [...(watchPr('stablyai/orca#54160').on ?? []), ...(one.on ?? [])] }
    expect(watchAgainLine(wait, prConflicted('stablyai/orca#54050', 1))).toContain(
      'watch-pr stablyai/orca#54050 --bot b1 --heard '
    )
    const after = watchAgain('stablyai/orca#54050', wait, prConflicted('stablyai/orca#54050', 1))
    expect(watchAgainLine(after, undefined)).toContain('watch-pr stablyai/orca#54050 --bot b1 ')
    // An event about anything else, such as an issue, never names the pull request.
    const issue: AutomationRunEvent = {
      ...prConflicted('stablyai/orca#20', 1),
      event: 'issue_closed'
    }
    expect(watchAgainLine(after, issue)).toContain('watch-pr stablyai/orca#54050 --bot b1 ')
  })

  it('a CI result it cannot read is never skipped, and a pull request it cannot name prints nothing', () => {
    const PR = 'stablyai/orca#54160'
    const passed = ciFinished(PR, HEAD_A, 1, 'passed')
    const unread = { ...passed, text: 'CI finished.' }
    const next = watchAgain(PR, watchPr(PR), passed)
    expect(wakes(next, [unread])).toEqual([true])
    expect(watchAgainLine(watchPr(PR), unread)).toBeNull()

    const unnamed = { ...next, on: next.on?.map((rule) => ({ ...rule, subject: 'ref-1' })) }
    expect(watchAgainLine(unnamed, undefined)).toBeNull()
  })

  it('the host refuses entries a run would not print', () => {
    const entry = `ci_finished stablyai/orca#54160 ci-finished:777:${HEAD_A}:1 passed`
    expect(AutomationOnceParam.safeParse({ heard: [entry] }).success).toBe(true)
    for (const heard of [
      [],
      ['ci_finished x'],
      ['review stablyai/orca#1 review-1 '],
      Array.from({ length: 9 }, () => entry)
    ]) {
      expect(AutomationOnceParam.safeParse({ heard }).success).toBe(false)
    }
  })

  it('a resumed wait hears everything again; a new deadline keeps what it was made knowing', () => {
    const PR = 'stablyai/orca#54050'
    const conflicted = prConflicted(PR, 1)
    const next = watchAgain(PR, watchPr(PR), conflicted)
    store.updateAutomation(next.id, { enabled: false })
    store.updateAutomation(next.id, { enabled: true })
    expect(wakes(next, [conflicted])).toEqual([true])

    const kept = watchAgain(PR, watchPr(PR), conflicted)
    store.updateAutomation(kept.id, { once: { by: NOW + 4 * 60 * 60 * 1000 } })
    expect(wakes(kept, [conflicted])).toEqual([false])
  })
})

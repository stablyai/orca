import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  captureConsole,
  expectNoMarkers,
  MARKERS,
  type ConsoleCall
} from '../../text-generation/failures/failure-log-containment.test-support'
import {
  resetFirstWorkBranchRenameState,
  startFirstWorkAttempt
} from './first-work-rename-attempts'
import { isFirstWorkGenerationBackingOff } from './first-work-generation-backoff'
import {
  failedGenerationVerdict,
  noDistinctBranchNameVerdict,
  unlistedBranchNamesVerdict
} from './first-work-rename-verdicts'

const WORKTREE = `repo-1::/repo/${MARKERS.worktree}`
const ERROR = `${MARKERS.label} failed: ${MARKERS.err}`
const FAILURE_OUTPUT = {
  label: MARKERS.label,
  exitCode: 1,
  stdout: MARKERS.out,
  stderr: MARKERS.err
}

let consoleCapture: ReturnType<typeof captureConsole>
let calls: ConsoleCall[]
beforeEach(() => {
  consoleCapture = captureConsole()
  calls = consoleCapture.calls
  resetFirstWorkBranchRenameState()
})
afterEach(() => consoleCapture.restore())

describe('first-work generation verdicts', () => {
  it('keeps a failed generation’s error for the person and logs a fixed line', () => {
    const setRenameError = vi.fn()

    const verdict = failedGenerationVerdict(
      WORKTREE,
      { error: ERROR, failureOutput: FAILURE_OUTPUT },
      { setRenameError }
    )

    expect(verdict).toEqual({ outcome: { kind: 'failed' }, settles: false, generationFailed: true })
    expect(setRenameError).toHaveBeenCalledExactlyOnceWith(WORKTREE, ERROR, FAILURE_OUTPUT)
    expect(calls).toEqual([
      { level: 'info', args: ['[auto-branch-rename] failed (generation failed)'] }
    ])
    expectNoMarkers(calls)
  })

  it('defers a canceled generation without recording an error', () => {
    const setRenameError = vi.fn()

    const verdict = failedGenerationVerdict(
      WORKTREE,
      { error: ERROR, canceled: true },
      { setRenameError }
    )

    expect(verdict).toEqual({
      outcome: { kind: 'deferred', reason: 'interrupted' },
      settles: false
    })
    expect(setRenameError).not.toHaveBeenCalled()
    expect(calls).toEqual([
      { level: 'info', args: ['[auto-branch-rename] retry-later (generation canceled)'] }
    ])
    expectNoMarkers(calls)
  })

  it('clears the error and settles when no distinct branch name is left', () => {
    const setRenameError = vi.fn()

    const verdict = noDistinctBranchNameVerdict(WORKTREE, { setRenameError })

    expect(verdict).toEqual({
      outcome: { kind: 'ineligible', reason: 'no-distinct-name' },
      settles: true
    })
    expect(setRenameError).toHaveBeenCalledExactlyOnceWith(WORKTREE, null)
  })
})

describe('first-work attempt failures', () => {
  it('backs off without logging the path when taken branch names cannot be listed', async () => {
    const entry = startFirstWorkAttempt(
      WORKTREE,
      'incarnation',
      async () => unlistedBranchNamesVerdict(),
      { readIncarnation: () => 'incarnation' },
      undefined
    )

    expect(await entry.promise).toMatchObject({
      outcome: { kind: 'deferred', reason: 'interrupted' }
    })
    expect(isFirstWorkGenerationBackingOff(WORKTREE, 'incarnation')).toBe(true)
    expect(calls).toEqual([
      {
        level: 'info',
        args: ['[auto-branch-rename] retry-later (could not list taken branch names)']
      }
    ])
    expectNoMarkers(calls)
  })

  it('logs a fixed line for an unexpected exception and retries later', async () => {
    const entry = startFirstWorkAttempt(
      WORKTREE,
      'incarnation',
      async () => {
        throw new Error(`${MARKERS.msg} ${MARKERS.slug}`, { cause: new Error(MARKERS.nest) })
      },
      { readIncarnation: () => 'incarnation' },
      undefined
    )

    expect(await entry.promise).toMatchObject({
      outcome: { kind: 'deferred', reason: 'interrupted' }
    })
    expect(calls).toEqual([{ level: 'warn', args: ['[auto-branch-rename] rename attempt failed'] }])
    expectNoMarkers(calls)
  })
})

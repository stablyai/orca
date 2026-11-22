import { describe, expect, it } from 'vitest'
import type { Translate } from '@/i18n/use-translate'
import { RUNS, fixtureRun } from './cloud-bots-run-fixtures'
import {
  cloudBotHandbackSavedLine,
  cloudBotReviewLine,
  cloudBotWorkspaceLine,
  myHandbackSaved
} from './cloud-bot-run-workspace-copy'

// The default text with its values filled in, as i18next renders an English default.
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test stand-in for i18next's overloaded t, called only with (key, default, values).
const t = ((_key: string, text: string, values?: Record<string, unknown>) => {
  const count = typeof values?.count === 'number' ? values.count : undefined
  const chosen =
    count === 1 && typeof values?.defaultValue_one === 'string' ? values.defaultValue_one : text
  return chosen.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => String(values?.[name] ?? ''))
}) as Translate

const ME = 'user_requester'
const workspace = RUNS.rebuiltAfterHandback.workspaces[0]
const T0 = 1_795_000_000_000

describe('where a task’s work lives', () => {
  it('says a rebuilt workspace lost its uncommitted files, with the commit it started from', () => {
    expect(cloudBotWorkspaceLine(workspace, t, 'en-US')).toBe(
      'Rebuilt from commit 2222222. Uncommitted files and running processes from the original are gone.'
    )
  })

  it('names how long an original disk is kept, and says nothing without a date', () => {
    const original = { ...workspace, lastStart: null, allocation: 'original' as const }
    expect(
      cloudBotWorkspaceLine({ ...original, diskUntil: Date.UTC(2026, 10, 25, 12) }, t, 'en-US')
    ).toBe('Original workspace, kept until Nov 25, 2026.')
    expect(cloudBotWorkspaceLine({ ...original, diskUntil: null }, t, 'en-US')).toBeNull()
  })
})

describe('kept old disks after a handback', () => {
  it('are shown only to the person whose takeover it was, until dismissed', () => {
    const run = RUNS.rebuiltAfterHandback
    expect(myHandbackSaved(run, ME)).toHaveLength(1)
    expect(myHandbackSaved(run, 'user_reviewer')).toEqual([])
    expect(myHandbackSaved(run, null)).toEqual([])
    const dismissed = fixtureRun({
      workspaces: [
        {
          ...workspace,
          handbackSaved: [{ ...workspace.handbackSaved![0], dismissedAt: T0 }]
        }
      ]
    })
    expect(myHandbackSaved(dismissed, ME)).toEqual([])
  })

  it('count files and commits when known, and fall back to plain words when not', () => {
    const entry = workspace.handbackSaved![0]
    expect(cloudBotHandbackSavedLine({ ...entry, dirtyFiles: 1, unpushedCommits: 2 }, t)).toBe(
      'Your unpushed changes (1 file, 2 commits) were saved on the old workspace. Open it from Needs you to copy them.'
    )
    expect(
      cloudBotHandbackSavedLine({ ...entry, dirtyFiles: null, unpushedCommits: null }, t)
    ).toBe(
      'Your unpushed changes were saved on the old workspace. Open it from Needs you to copy them.'
    )
  })
})

describe('the review window', () => {
  it('says until when Orca watches the open PR, and that it stopped', () => {
    expect(
      cloudBotReviewLine(
        { ...RUNS.waitingReview, reviewWindowEndsAt: Date.UTC(2026, 11, 2, 12) },
        t,
        'en-US'
      )
    ).toBe('Follow-ups update this PR. Orca watches it until Dec 2, 2026.')
    expect(cloudBotReviewLine(RUNS.reviewEnded, t, 'en-US')).toBe(
      'Orca stopped watching this PR; it’s still open.'
    )
    expect(cloudBotReviewLine(RUNS.finished, t, 'en-US')).toBeNull()
  })
})

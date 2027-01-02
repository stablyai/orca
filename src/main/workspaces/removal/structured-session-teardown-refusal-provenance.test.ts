import { describe, expect, it } from 'vitest'
import {
  classifyWorktreeRemovalFailure,
  isLockedWorktreeRemovalError,
  createLockedWorktreeRemovalError,
  isUncheckedWorktreeRemovalRefusal,
  UNCHECKED_REMOVAL_REFUSAL,
  RUNNING_AGENT_SESSION_REMOVAL_PREFIX,
  STILL_LIVE_DETAIL_PREFIX,
  SUBMODULE_REMOVAL_REFUSAL,
  UNSTOPPED_PTY_DETAIL_SEPARATOR,
  UNSTOPPED_PTY_REMOVAL_PREFIX,
  WORKTREE_TEARDOWN_FORCE_HINT,
  LOCKED_WORKTREE_REMOVAL_PREFIX
} from '#shared/worktree/removal/removal'
import {
  readStructuredSessionTeardownRefusal,
  StructuredSessionTeardownRefusedError,
  STRUCTURED_SESSION_TEARDOWN_REFUSAL_KIND
} from '#shared/worktree/removal/structured-session-teardown-refusal'
import {
  ARCHIVE_HOOK_FAILED_REMOVAL_CODE,
  ARCHIVE_HOOK_FAILED_REMOVAL_PREFIX,
  formatArchiveHookFailure,
  WorktreeArchiveHookFailedError
} from '#shared/worktree/removal/archive-hook-removal-gate'
import { RecipeWorkspaceRemovalError } from '#shared/remote-runtime/ephemeral-vm-recipes/recipe-host-removal'
import {
  isNestedWorktreeRemovalError,
  NESTED_WORKTREE_REMOVAL_PREFIX
} from '#shared/worktree/removal/nested-removal'
import type { GitWorktreeInfo } from '#shared/worktree/types'
import { formatWorktreeRemovalError } from '../paths/worktree-logic'
import { deleteLostContact } from '../../runtime/workspaces/lifecycle/workspace-lifecycle-commands'
import {
  removeNestedWorktreePlanChildren,
  withNestedDeletionContext
} from './nested-worktree-removal-plan'

const STRICT = { force: false, allowUnverifiedPtyStop: false }

// The producer's grammar, with a user-chosen path that quotes every other marker.
function refusalMessage(path: string): string {
  return `${RUNNING_AGENT_SESSION_REMOVAL_PREFIX} repo-1::${path}${UNSTOPPED_PTY_DETAIL_SEPARATOR}could not confirm these closed: 1 agent session (stub). ${WORKTREE_TEARDOWN_FORCE_HINT}`
}

const HOSTILE_PATH = `/w/${RUNNING_AGENT_SESSION_REMOVAL_PREFIX}${UNSTOPPED_PTY_DETAIL_SEPARATOR}${STILL_LIVE_DETAIL_PREFIX} ${LOCKED_WORKTREE_REMOVAL_PREFIX} ${UNSTOPPED_PTY_REMOVAL_PREFIX} ${SUBMODULE_REMOVAL_REFUSAL} ${ARCHIVE_HOOK_FAILED_REMOVAL_PREFIX}`

function worktree(path: string): GitWorktreeInfo {
  return {
    path,
    head: '1111111',
    branch: `refs/heads${path}`,
    isBare: false,
    isMainWorktree: false
  }
}

describe('structured-session teardown refusal provenance', () => {
  it('keeps archive and Git lock refusals distinct when they quote one another', async () => {
    const child = worktree('/w/parent/cannot remove a locked working tree')
    const failure = await removeNestedWorktreePlanChildren(
      'repo-1',
      [child, worktree('/w/parent')],
      async () => {
        throw new WorktreeArchiveHookFailedError({
          worktreePath: child.path,
          outcome: 'exited',
          exitCode: 128,
          output: `fatal: cannot remove a locked working tree\n${NESTED_WORKTREE_REMOVAL_PREFIX} /w/other`
        })
      }
    ).catch((error: Error) => error)
    if (!(failure instanceof Error)) {
      throw new Error('child removal unexpectedly succeeded')
    }
    expect(isLockedWorktreeRemovalError(failure.message)).toBe(false)
    expect(isNestedWorktreeRemovalError(failure.message)).toBe(false)
    const lock = createLockedWorktreeRemovalError(failure.message)
    expect(isNestedWorktreeRemovalError(lock.message)).toBe(false)
    expect(classifyWorktreeRemovalFailure(lock.message, STRICT, null)).toEqual({
      forceDeleteReason: null,
      canWaiveArchiveHook: false,
      locked: true
    })
  })

  it('never selects a session reason from text alone', () => {
    const genuine = refusalMessage('/w/feature')
    const archive = formatArchiveHookFailure({
      worktreePath: '/w/feature',
      outcome: 'exited',
      exitCode: 1,
      output: genuine
    })
    const git = formatWorktreeRemovalError(
      new Error('fatal: could not remove'),
      `/w/${RUNNING_AGENT_SESSION_REMOVAL_PREFIX}${UNSTOPPED_PTY_DETAIL_SEPARATOR}${STILL_LIVE_DETAIL_PREFIX}`,
      false
    )
    const nested = `Could not delete nested worktree /w/feature/child: ${genuine}`

    for (const text of [genuine, archive, git, nested]) {
      const verdict = classifyWorktreeRemovalFailure(text, STRICT, null)
      expect(verdict.forceDeleteReason).not.toBe('running-agent-session')
      expect(verdict.forceDeleteReason).not.toBe('running-agent-session-live')
    }
    expect(classifyWorktreeRemovalFailure(archive, STRICT, null)).toEqual({
      forceDeleteReason: null,
      canWaiveArchiveHook: true,
      locked: false
    })
  })

  it('selects the reason from proof whatever the text says', () => {
    for (const [observation, reason] of [
      ['live', 'running-agent-session-live'],
      ['unverifiable', 'running-agent-session']
    ] as const) {
      const error = new StructuredSessionTeardownRefusedError(
        refusalMessage(HOSTILE_PATH),
        observation
      )
      const proof = readStructuredSessionTeardownRefusal(JSON.parse(JSON.stringify(error.data)))
      expect(classifyWorktreeRemovalFailure(error.message, STRICT, proof)).toEqual({
        forceDeleteReason: reason,
        canWaiveArchiveHook: false,
        locked: false
      })
      expect(
        classifyWorktreeRemovalFailure(
          error.message,
          { force: true, allowUnverifiedPtyStop: true },
          proof
        ).forceDeleteReason
      ).toBeNull()
    }

    for (const malformed of [
      { kind: 'other', observation: 'live' },
      { kind: STRUCTURED_SESSION_TEARDOWN_REFUSAL_KIND, observation: 'exited' },
      { kind: STRUCTURED_SESSION_TEARDOWN_REFUSAL_KIND },
      null,
      'live',
      42
    ]) {
      expect(readStructuredSessionTeardownRefusal(malformed)).toBeNull()
    }

    // The path quotes the PTY marker without the live one, so text alone reads as lost contact.
    const message = refusalMessage(`/w/${UNSTOPPED_PTY_REMOVAL_PREFIX}`)
    const refusal = new StructuredSessionTeardownRefusedError(message, 'unverifiable')
    const relayedData = JSON.parse(JSON.stringify(refusal.data))
    expect(deleteLostContact(refusal)).toBe(false)
    expect(
      deleteLostContact(new RecipeWorkspaceRemovalError('runtime_error', message, relayedData))
    ).toBe(false)
    expect(deleteLostContact(new RecipeWorkspaceRemovalError('runtime_error', message))).toBe(true)
  })

  it("keeps proof only for the target's own refusal through nesting", async () => {
    const own = new StructuredSessionTeardownRefusedError(refusalMessage('/w/parent'), 'live')
    const suffixed = withNestedDeletionContext(
      own,
      {
        nestedPreservedBranches: [
          { worktreeId: 'repo-1::/w/parent/child', branchName: 'child', head: '1111111' }
        ]
      },
      ['/w/parent/child']
    )
    if (!(suffixed instanceof StructuredSessionTeardownRefusedError)) {
      throw new Error('the suffix wrapper dropped the refusal class')
    }
    expect(suffixed.data.observation).toBe('live')
    expect(suffixed.message).toContain('Branches kept after nested deletions: child.')

    const child = worktree('/w/parent/child')
    const childRefusal = removeNestedWorktreePlanChildren(
      'repo-1',
      [child, worktree('/w/parent')],
      async () => {
        throw new StructuredSessionTeardownRefusedError(refusalMessage(child.path), 'live')
      }
    )
    await expect(childRefusal).rejects.toThrow(`Could not delete nested worktree ${child.path}`)
    await expect(childRefusal).rejects.not.toBeInstanceOf(StructuredSessionTeardownRefusedError)
  })

  it("tells a paired client what is already deleted and keeps the target's own refusal code", () => {
    const own = new WorktreeArchiveHookFailedError({
      worktreePath: '/w/parent',
      outcome: 'exited',
      exitCode: 1,
      output: ''
    })
    const failure = withNestedDeletionContext(own, {}, ['/w/parent/a', '/w/parent/x/b'])
    expect(failure).toMatchObject({
      code: ARCHIVE_HOOK_FAILED_REMOVAL_CODE,
      data: own.data,
      message: expect.stringMatching(/^Archive hook failed .* Already deleted: a, b\.$/)
    })
    expect(withNestedDeletionContext(own, {}, [])).toBe(own)
  })

  it('keeps an unchecked parent recognizable once "deleted nothing" is untrue', () => {
    const failure = withNestedDeletionContext(new Error(UNCHECKED_REMOVAL_REFUSAL), {}, ['/w/p/a'])
    const message = failure instanceof Error ? failure.message : ''
    expect(message).not.toContain('deleted nothing')
    for (const text of [message, UNCHECKED_REMOVAL_REFUSAL]) {
      expect(isUncheckedWorktreeRemovalRefusal(text)).toBe(true)
      expect(classifyWorktreeRemovalFailure(text, STRICT, null).forceDeleteReason).toBe(
        'submodules'
      )
    }
  })
})

import { describe, expect, it } from 'vitest'
import {
  ARCHIVE_HOOK_FAILED_REMOVAL_PREFIX,
  formatArchiveHookFailure
} from '../../../shared/worktree/removal/archive-hook-removal-gate'
import {
  classifyWorktreeForceDeleteReason,
  RUNNING_AGENT_SESSION_REMOVAL_PREFIX,
  UNSTOPPED_PTY_REMOVAL_PREFIX,
  WORKTREE_TEARDOWN_FORCE_HINT
} from '../../../shared/worktree/removal/removal'
import {
  readWorktreeSessionTeardownRefusal,
  WorktreeSessionTeardownRefusal
} from '../../../shared/worktree/removal/session-teardown-refusal'
import { RecipeWorkspaceRemovalError } from '../../../shared/remote-runtime/ephemeral-vm-recipes/recipe-host-removal'
import { RemoteRuntimeClientError } from '../../../shared/remote-runtime/remote-runtime-client-error'
import { formatWorktreeRemovalError } from '../../ipc/worktrees/paths/worktree-logic'
import { runtimeEnvironmentCallFailure } from '../../ipc/runtime-environments/requests/runtime-environment-call-failure'
import { mapRuntimeError } from '../../runtime/rpc/responses/rpc-response'
import { structuredSessionTeardownRefusal } from '../../runtime/workspaces/removal/structured-session-worktree-teardown'
import { withNestedPreservedBranches } from './nested-worktree-removal-plan'

const ID = 'repo-1::/work/feature'
const META = { runtimeId: 'rt-1' }

function dataFor(worktreeId: string, observation: 'live' | 'unconfirmed') {
  return {
    kind: 'worktree-session-teardown-refusal',
    worktreeId,
    observation,
    phase: 'before-checkout-file-deletion'
  }
}

describe('session refusal producer', () => {
  it.each([
    [
      'all unverifiable',
      ID,
      [{ sessionId: 's1', agent: 'codex', status: 'unverifiable' as const }],
      `${RUNNING_AGENT_SESSION_REMOVAL_PREFIX} ${ID} — could not confirm these closed: 1 agent session (codex). ${WORKTREE_TEARDOWN_FORCE_HINT}`,
      'unconfirmed' as const
    ],
    [
      'one live',
      ID,
      [
        { sessionId: 's1', agent: 'codex', status: 'live' as const },
        { sessionId: 's2', agent: 'claude', status: 'unverifiable' as const }
      ],
      `${RUNNING_AGENT_SESSION_REMOVAL_PREFIX} ${ID} — still live: 1 agent session (codex); could not confirm these closed: 1 agent session (claude). ${WORKTREE_TEARDOWN_FORCE_HINT}`,
      'live' as const
    ],
    [
      'an id that spells " — still live:"',
      'repo-1::/work/x — still live: y',
      [{ sessionId: 's1', agent: 'codex', status: 'unverifiable' as const }],
      `${RUNNING_AGENT_SESSION_REMOVAL_PREFIX} repo-1::/work/x — still live: y — could not confirm these closed: 1 agent session (codex). ${WORKTREE_TEARDOWN_FORCE_HINT}`,
      'unconfirmed' as const
    ]
  ])(
    'keeps the text and reads the observation for %s',
    (_name, worktreeId, unstopped, text, observation) => {
      const refusal = structuredSessionTeardownRefusal(worktreeId, unstopped)
      expect(refusal.message).toBe(text)
      expect(refusal.data).toEqual(dataFor(worktreeId, observation))
    }
  )

  it.each([
    ['a lock marker', 'repo-1::/work/cannot remove a locked working tree'],
    ['a PTY marker', `repo-1::/work/${UNSTOPPED_PTY_REMOVAL_PREFIX}`],
    ['an archive marker', `repo-1::/work/${ARCHIVE_HOOK_FAILED_REMOVAL_PREFIX}`],
    ['a timeout marker', 'repo-1::/work/request timed out']
  ])(
    'classifies an id carrying %s as the session reason, waived only by stop consent',
    (_name, worktreeId) => {
      const refusal = structuredSessionTeardownRefusal(worktreeId, [
        { sessionId: 's1', agent: 'codex', status: 'unverifiable' }
      ])
      const provenance = {
        sessionRefusal: readWorktreeSessionTeardownRefusal(refusal, worktreeId) !== null,
        archiveRefusal: false
      }
      expect(classifyWorktreeForceDeleteReason(refusal.message, false, false, provenance)).toBe(
        'running-agent-session'
      )
      expect(classifyWorktreeForceDeleteReason(refusal.message, true, true, provenance)).toBeNull()
    }
  )
})

describe('session reason origin', () => {
  const sessionText = `${RUNNING_AGENT_SESSION_REMOVAL_PREFIX} ${ID} — still live: 1 agent session (codex). ${WORKTREE_TEARDOWN_FORCE_HINT}`
  const childRefusal = new WorktreeSessionTeardownRefusal(sessionText, {
    worktreeId: `${ID}/child`,
    observation: 'live'
  })
  it.each([
    [
      'archive text whose output holds the session marker',
      new Error(
        formatArchiveHookFailure({
          worktreePath: '/work/feature',
          outcome: 'exited',
          exitCode: 1,
          output: sessionText
        })
      )
    ],
    [
      'a formatted Git failure',
      new Error(formatWorktreeRemovalError(new Error(sessionText), '/work/feature', false))
    ],
    ['a raw filesystem message', new Error(`EBUSY: resource busy, rmdir '/work/${sessionText}'`)],
    ['the unregistered (untyped) refusal text', new Error(sessionText)],
    ['a nested child refusal for the parent', childRefusal]
  ])('gives no session provenance or reason for %s', (_name, error) => {
    expect(readWorktreeSessionTeardownRefusal(error, ID)).toBeNull()
    expect(classifyWorktreeForceDeleteReason(error.message)).not.toBe('running-agent-session')
  })
})

describe('session refusal transport', () => {
  const refusal = structuredSessionTeardownRefusal(ID, [
    { sessionId: 's1', agent: 'codex', status: 'unverifiable' }
  ])

  it('maps first, before any message sniffer, keeping code and text', () => {
    const wslPathId = 'repo-1::/work/terminal_held_wsl_distro_stopped:Ubuntu/feature'
    const wslPathRefusal = structuredSessionTeardownRefusal(wslPathId, [
      { sessionId: 's1', agent: 'codex', status: 'live' }
    ])
    for (const [error, worktreeId, observation] of [
      [refusal, ID, 'unconfirmed'],
      [wslPathRefusal, wslPathId, 'live']
    ] as const) {
      expect(mapRuntimeError('req', META, error)).toEqual({
        id: 'req',
        ok: false,
        error: {
          code: 'runtime_error',
          message: error.message,
          data: dataFor(worktreeId, observation)
        },
        _meta: META
      })
    }
  })

  it('relays recipe and environment-adapter data under the failed envelope error', () => {
    const relayed = new RecipeWorkspaceRemovalError('runtime_error', refusal.message, refusal.data)
    expect(mapRuntimeError('req', META, relayed).error).toEqual({
      code: 'runtime_error',
      message: refusal.message,
      data: dataFor(ID, 'unconfirmed')
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the failure envelope reads only the environment's runtimeId.
    const environment = { runtimeId: 'rt-2' } as Parameters<typeof runtimeEnvironmentCallFailure>[0]
    const failure = runtimeEnvironmentCallFailure(
      environment,
      'worktree.rm',
      new RemoteRuntimeClientError('runtime_error', refusal.message, { data: refusal.data })
    )
    expect(failure).toEqual({
      id: 'worktree.rm',
      ok: false,
      error: { code: 'runtime_error', message: refusal.message, data: dataFor(ID, 'unconfirmed') },
      _meta: { runtimeId: 'rt-2' }
    })
    expect(failure).not.toHaveProperty('data')
  })

  it('keeps the type and data across the nested preserved-branch suffix', () => {
    const wrapped = withNestedPreservedBranches(refusal, [
      { worktreeId: `${ID}/child`, branchName: 'feat-a' }
    ])
    if (!(wrapped instanceof WorktreeSessionTeardownRefusal)) {
      throw new Error('expected the typed refusal to survive the suffix')
    }
    expect(wrapped.message).toBe(`${refusal.message} Branches kept after nested deletions: feat-a.`)
    expect(readWorktreeSessionTeardownRefusal(wrapped, ID)).toEqual(dataFor(ID, 'unconfirmed'))
    expect(wrapped.cause).toBe(refusal)
  })
})

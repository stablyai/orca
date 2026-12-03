import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { RecipeWorkspaceRemovalError } from '../../../../shared/remote-runtime/ephemeral-vm-recipes/recipe-host-removal'
import {
  formatArchiveHookFailure,
  WorktreeArchiveHookFailedError
} from '../../../../shared/worktree/removal/archive-hook-removal-gate'
import { UNSTOPPED_PTY_REMOVAL_PREFIX } from '../../../../shared/worktree/removal/removal'
import { rpcFailure } from '../../../ephemeral-vm/workspace-removal'
import { withNestedPreservedBranches } from '../../../workspaces/removal/nested-worktree-removal-plan'
import { mapRuntimeError } from '../../rpc/responses/rpc-response'
import { structuredSessionTeardownRefusal } from '../removal/structured-session-worktree-teardown'
import { WORKSPACE_DELETED_ERROR } from './workspace-lifecycle-command'
import {
  buildRecipeWorkspaceDeleteCommand,
  deleteLostContact,
  queueWorkspaceDelete,
  workspaceLifecycleKey,
  type RecipeWorkspaceDeleteIntent
} from './workspace-lifecycle-commands'
import { WorkspaceLifecycleQueue } from './workspace-lifecycle-queue'

const NFC_ID = 'repo-1::/work/café'
const NFD_ID = 'repo-1::/work/café'
const KEY = workspaceLifecycleKey(LOCAL_EXECUTION_HOST_ID, NFC_ID)
const PTY_TEXT = `${UNSTOPPED_PTY_REMOVAL_PREFIX} ${NFC_ID} — could not confirm 1 PTY stopped (request timed out)`
const NO_INTENT: RecipeWorkspaceDeleteIntent = {
  force: false,
  runHooks: false,
  allowUnverifiedPtyStop: false,
  allowFailedArchiveHook: false
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

function gate() {
  let release!: () => void
  let fail!: (error: unknown) => void
  const promise = new Promise<string>((resolve, reject) => {
    release = () => resolve('removed')
    fail = reject
  })
  return { promise, release, fail }
}

function settledState(reply: Promise<unknown>): Promise<string> {
  return Promise.race([
    reply.then(
      () => 'resolved',
      (error: unknown) => `rejected: ${error instanceof Error ? error.message : String(error)}`
    ),
    flush().then(() => 'pending')
  ])
}

function lifecycleRuntime(queue: WorkspaceLifecycleQueue) {
  return {
    workspaceLifecycle: queue,
    listRepos: () => [],
    showManagedWorktree: async (selector: string) => ({ id: selector.slice(3), repoId: 'repo-1' }),
    listTerminals: async () => ({ terminals: [] })
  }
}

/** Paused behind an unconfirmed sleep whose owner never answers, so unforced deletes stay queued. */
async function pausedQueue(): Promise<WorkspaceLifecycleQueue> {
  const queue = new WorkspaceLifecycleQueue(() => new Promise<void>(() => {}))
  await queue.submit(KEY, {
    kind: 'sleep',
    run: async () => false,
    outcome: () => 'unverifiable',
    observe: () => new Promise<void>(() => {})
  })
  return queue
}

function rpcDelete(
  queue: WorkspaceLifecycleQueue,
  worktreeId: string,
  requested: {
    waitForBackgroundRemoval: boolean
    allowUnverifiedPtyStop?: boolean
    deleteBranch?: boolean
  },
  run: () => Promise<string>
): Promise<string> {
  return queueWorkspaceDelete(
    lifecycleRuntime(queue),
    `id:${worktreeId}`,
    undefined,
    requested,
    run
  )
}

describe('delete reply sharing', () => {
  it('never hands one subject or wait mode another request’s reply', async () => {
    const queue = new WorkspaceLifecycleQueue()
    const held = gate()
    const refusal = structuredSessionTeardownRefusal(NFC_ID, [
      { sessionId: 's1', agent: 'codex', status: 'live' }
    ])
    const first = rpcDelete(queue, NFC_ID, { waitForBackgroundRemoval: true }, () => held.promise)
    const sameExact = rpcDelete(
      queue,
      NFC_ID,
      { waitForBackgroundRemoval: true },
      async () => 'other'
    )
    const refused = Promise.all([
      expect(
        rpcDelete(queue, NFD_ID, { waitForBackgroundRemoval: true }, async () => 'other')
      ).rejects.toThrow(`Worktree deletion already in progress: ${NFD_ID}`),
      expect(
        rpcDelete(queue, NFC_ID, { waitForBackgroundRemoval: false }, async () => 'other')
      ).rejects.toThrow(`Worktree deletion already in progress: ${NFC_ID}`)
    ])
    await refused
    held.fail(refusal)
    await expect(first).rejects.toBe(refusal)
    await expect(sameExact).rejects.toBe(refusal)
  })

  it('lets a forced delete replace only an unforced queued delete of the same subject', async () => {
    const queue = await pausedQueue()
    const waiting = rpcDelete(
      queue,
      NFC_ID,
      { waitForBackgroundRemoval: true },
      async () => 'unforced'
    )
    await flush()
    const otherSubject = rpcDelete(
      queue,
      NFD_ID,
      { waitForBackgroundRemoval: true, allowUnverifiedPtyStop: true },
      async () => 'forced-other'
    )
    await expect(otherSubject).rejects.toThrow('Worktree deletion already in progress')
    expect(await settledState(waiting)).toBe('pending')

    const held = gate()
    const forced = rpcDelete(
      queue,
      NFC_ID,
      { waitForBackgroundRemoval: true, allowUnverifiedPtyStop: true, deleteBranch: false },
      () => held.promise
    )
    await expect(waiting).rejects.toThrow(WORKSPACE_DELETED_ERROR)
    await flush()
    const forcedAgain = rpcDelete(
      queue,
      NFC_ID,
      { waitForBackgroundRemoval: true, allowUnverifiedPtyStop: true, deleteBranch: true },
      async () => 'forced-again'
    )
    await expect(forcedAgain).rejects.toThrow('Worktree deletion already in progress')
    held.release()
    expect(await forced).toBe('removed')
  })
})

describe('recipe delete command', () => {
  it.each<[RecipeWorkspaceDeleteIntent, string, boolean]>([
    [
      { ...NO_INTENT, force: true },
      'recipe:force:skip-hooks:require-pty-stop:require-archive:legacy-branch',
      false
    ],
    [
      { ...NO_INTENT, allowUnverifiedPtyStop: true },
      'recipe:normal:skip-hooks:allow-unverified-pty:require-archive:legacy-branch',
      true
    ],
    [
      { ...NO_INTENT, deleteBranch: true },
      'recipe:normal:skip-hooks:require-pty-stop:require-archive:delete-branch',
      false
    ],
    [
      { ...NO_INTENT, deleteBranch: false },
      'recipe:normal:skip-hooks:require-pty-stop:require-archive:keep-branch',
      false
    ],
    [
      {
        ...NO_INTENT,
        approvedNestedWorktrees: [{ path: '/work/a', head: 'abc', branch: 'refs/heads/a' }]
      },
      'recipe:normal:skip-hooks:require-pty-stop:require-archive:legacy-branch:nested:[{"path":"/work/a","head":"abc","branch":"refs/heads/a"}]',
      false
    ],
    [
      {
        ...NO_INTENT,
        approvedNestedWorktrees: [{ path: '/work/b', head: 'abc', branch: 'refs/heads/b' }]
      },
      'recipe:normal:skip-hooks:require-pty-stop:require-archive:legacy-branch:nested:[{"path":"/work/b","head":"abc","branch":"refs/heads/b"}]',
      false
    ]
  ])(
    'keys the intent it forwards and bypasses a pause only on stop consent (%#)',
    (intent, key, force) => {
      const command = buildRecipeWorkspaceDeleteCommand(NFC_ID, intent, async () => 'x')
      expect(command.delete).toEqual({
        key,
        force,
        label: NFC_ID,
        subject: `id:${NFC_ID}`,
        waits: true
      })
    }
  )

  it('shares one reply only for the same intent, and never with a plain delete', async () => {
    const queue = new WorkspaceLifecycleQueue()
    const held = gate()
    const first = queue.submit(
      KEY,
      buildRecipeWorkspaceDeleteCommand(NFC_ID, NO_INTENT, () => held.promise)
    )
    const same = queue.submit(
      KEY,
      buildRecipeWorkspaceDeleteCommand(NFC_ID, NO_INTENT, async () => 'x')
    )
    await Promise.all([
      expect(
        queue.submit(
          KEY,
          buildRecipeWorkspaceDeleteCommand(
            NFC_ID,
            { ...NO_INTENT, deleteBranch: true },
            async () => 'x'
          )
        )
      ).rejects.toThrow('Worktree deletion already in progress'),
      expect(
        rpcDelete(queue, NFC_ID, { waitForBackgroundRemoval: true }, async () => 'x')
      ).rejects.toThrow('Worktree deletion already in progress')
    ])
    held.release()
    expect(await first).toBe('removed')
    expect(await same).toBe('removed')
  })

  it('lets a stop waiver replace a paused plain delete of the same workspace only', async () => {
    const queue = await pausedQueue()
    const waiting = rpcDelete(
      queue,
      NFC_ID,
      { waitForBackgroundRemoval: true },
      async () => 'unforced'
    )
    await flush()
    const stopWaiver = { ...NO_INTENT, allowUnverifiedPtyStop: true }
    await expect(
      queue.submit(
        KEY,
        buildRecipeWorkspaceDeleteCommand(NFD_ID, stopWaiver, async () => 'other')
      )
    ).rejects.toThrow('Worktree deletion already in progress')
    expect(await settledState(waiting)).toBe('pending')

    const forced = queue.submit(
      KEY,
      buildRecipeWorkspaceDeleteCommand(NFC_ID, stopWaiver, async () => 'recipe')
    )
    expect(await settledState(forced)).toBe('resolved')
    await expect(waiting).rejects.toThrow(WORKSPACE_DELETED_ERROR)
    expect(await forced).toBe('recipe')
  })

  it.each([
    [
      'a stop waiver runs past the pause',
      { ...NO_INTENT, allowUnverifiedPtyStop: true },
      'resolved'
    ],
    ['Git force alone waits behind it', { ...NO_INTENT, force: true }, 'pending']
  ])('%s', async (_name, intent, state) => {
    const queue = await pausedQueue()
    const reply = queue.submit(
      KEY,
      buildRecipeWorkspaceDeleteCommand(NFC_ID, intent, async () => 'removed')
    )
    await flush()
    expect(await settledState(reply)).toBe(state)
  })
})

describe('definite refusals never read as lost contact', () => {
  const archiveFailure = {
    worktreePath: '/work/feature',
    outcome: 'exited' as const,
    exitCode: 1,
    output: PTY_TEXT
  }
  const archiveError = new WorktreeArchiveHookFailedError(archiveFailure)
  const nestedSuffix = ' Branches kept after nested deletions: feat-a, feat b.'

  it('lets a typed session refusal relayed by a recipe settle without pausing', async () => {
    const queue = new WorkspaceLifecycleQueue()
    const refusal = structuredSessionTeardownRefusal(`${NFC_ID}/${PTY_TEXT}`, [
      { sessionId: 's1', agent: 'codex', status: 'unverifiable' }
    ])
    const relayed = new RecipeWorkspaceRemovalError('runtime_error', refusal.message, refusal.data)
    const reply = queue.submit(
      KEY,
      buildRecipeWorkspaceDeleteCommand(NFC_ID, NO_INTENT, async () => {
        throw relayed
      })
    )
    await expect(reply).rejects.toBe(relayed)
    expect(queue.pausedKeys()).toEqual([])
    const next = queue.submit(
      KEY,
      buildRecipeWorkspaceDeleteCommand(NFC_ID, NO_INTENT, async () => 'removed')
    )
    expect(await next).toBe('removed')

    const dataless = new RecipeWorkspaceRemovalError('runtime_error', refusal.message)
    await expect(
      queue.submit(
        KEY,
        buildRecipeWorkspaceDeleteCommand(NFC_ID, NO_INTENT, async () => {
          throw dataless
        })
      )
    ).rejects.toBe(dataless)
    expect(queue.pausedKeys()).toEqual([KEY])
  })

  it('carries a guest’s nested archive refusal to the owner queue without pausing it', async () => {
    const guestError = withNestedPreservedBranches(archiveError, [
      { worktreeId: `${NFC_ID}/a`, branchName: 'feat-a' },
      { worktreeId: `${NFC_ID}/b`, branchName: 'feat b' }
    ])
    const envelope = mapRuntimeError('req', { runtimeId: 'rt-1' }, guestError)
    expect(envelope.error).toEqual({
      code: 'runtime_error',
      message: `${formatArchiveHookFailure(archiveFailure)}${nestedSuffix}`
    })
    const relayed = rpcFailure(envelope)
    expect(relayed).toBeInstanceOf(RecipeWorkspaceRemovalError)
    const queue = new WorkspaceLifecycleQueue()
    const reply = queue.submit(
      KEY,
      buildRecipeWorkspaceDeleteCommand(NFC_ID, NO_INTENT, async () => {
        throw relayed
      })
    )
    await expect(reply).rejects.toBe(relayed)
    expect(queue.pausedKeys()).toEqual([])
  })

  it.each([
    ['the archive class with PTY output', archiveError, false],
    [
      'the recipe archive code',
      new RecipeWorkspaceRemovalError('worktree_archive_hook_failed', archiveError.message),
      false
    ],
    [
      'the in-process nested wrapper',
      withNestedPreservedBranches(archiveError, [{ worktreeId: 'x', branchName: 'feat-a' }]),
      false
    ],
    ['a plain Error with the same text', new Error(archiveError.message), true],
    [
      'a recipe runtime_error without the suffix',
      new RecipeWorkspaceRemovalError('runtime_error', archiveError.message),
      true
    ],
    [
      'a recipe runtime_error with an empty branch list',
      new RecipeWorkspaceRemovalError(
        'runtime_error',
        `${archiveError.message} Branches kept after nested deletions: .`
      ),
      true
    ],
    [
      'a recipe runtime_error with no final period',
      new RecipeWorkspaceRemovalError(
        'runtime_error',
        `${archiveError.message} Branches kept after nested deletions: feat-a`
      ),
      true
    ]
  ])('%s', (_name, error, lostContact) => {
    expect(deleteLostContact(error)).toBe(lostContact)
  })
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BranchAutoRenameAttemptEvent } from '../../../shared/worktree/branch-auto-rename-attempt'
import {
  isFirstWorkGenerationBackingOff,
  pauseFirstWorkAutomaticAttempts
} from './first-work-generation-backoff'
import { installFirstWorkRenameHookSubscription } from './first-work-rename-hook-subscription'
import { dismissFirstWorkRename } from './first-work-rename-dismiss'
import {
  installFirstWorkAttemptNotifier,
  isFirstWorkRenameSettled,
  resetFirstWorkBranchRenameState,
  waitForFirstWorkAttempt
} from './first-work-rename-attempts'
import { retryFirstWorkRename, type FirstWorkRetryDeps } from './first-work-rename-retry'
import { maybeAutoRenameWorkspaceOnFirstStructuredTurn } from './first-work-structured-session-rename'

type GitReply = { stdout: string } | { error: Error }

type Hoisted = {
  gitCalls: string[][]
  reply: (args: string[]) => GitReply | Promise<GitReply>
  hookListener?: (event: unknown) => void
}

const h = vi.hoisted(() => {
  const state: Hoisted = { gitCalls: [], reply: () => ({ stdout: '' }) }
  return state
})

// The child-process seam only: the real git runner and resolver run above it.
vi.mock('../../git/command-runner/process-capture/exec-file-capture', () => ({
  execFileCapture: async (
    _binary: string,
    args: string[],
    options: { onChildTerminated?: () => void }
  ) => {
    h.gitCalls.push(args)
    const reply = await h.reply(args)
    options.onChildTerminated?.()
    if ('error' in reply) {
      throw reply.error
    }
    return { stdout: reply.stdout, stderr: '' }
  },
  execFileCaptureToTermination: () => Promise.reject(new Error('unused'))
}))
vi.mock('../../git/command-runner/host-routing/git-command-resolution', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  pendingWslDirectGitReadEnvironment: () => null,
  resolveGitCommand: (args: string[], options: { cwd: string }) => ({
    binary: 'git',
    args,
    cwd: options.cwd,
    wsl: null,
    wslMode: null
  }),
  resolveGitCommandAsync: async (args: string[], options: { cwd: string }) => ({
    binary: 'git',
    args,
    cwd: options.cwd,
    wsl: null,
    wslMode: null
  })
}))
vi.mock('../../git/worktrees/checkout/branch-rename', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  probeBranchUpstream: async () => ({ outcome: 'no-upstream' })
}))
vi.mock('../../text-generation/commit-message-text-generation', () => ({
  resolveCommitMessageSettings: () => ({ ok: true, params: { agentId: 'claude' } }),
  generateBranchNameFromContext: async () => ({ success: false, canceled: true, error: 'x' })
}))
vi.mock('./first-work-generation-target', () => ({
  stoppedGenerationDistro: async () => null,
  prepareGenerationTarget: async () => ({ kind: 'ready', target: {} })
}))
vi.mock('../server/agent-hook-server', () => ({
  agentHookServer: {
    subscribeEnrichedStatus: (listener: (event: unknown) => void) => {
      h.hookListener = listener
      return () => {}
    }
  }
}))

const ID = 'repo-1::/orca-test/worktrees/nautilus'
const T0 = Date.UTC(2026, 0, 1)
let incarnation = 'incarnation-1'
let repoConnectionId: string | null = null
const renameErrors: (string | null)[] = []

const deps: FirstWorkRetryDeps = {
  readIncarnation: () => incarnation,
  getSettings: () => ({ autoRenameBranchFromWork: true, branchPrefix: 'none' }),
  getRepo: () => ({
    id: 'repo-1',
    path: '/orca-test/repo',
    displayName: 'repo',
    badgeColor: '#000000',
    addedAt: 0,
    connectionId: repoConnectionId
  }),
  getAgentEnvResolvers: () => undefined,
  getGenerationRuntime: () => ({ kind: 'host' }),
  getCurrentDisplayName: () => undefined,
  canRenameOrcaCreatedBranch: () => true,
  setDisplayName: () => {},
  getTaskFolder: () => undefined,
  setTaskFolderMembers: () => {},
  setRenameError: (_id, error) => {
    renameErrors.push(error)
  },
  resolveWorktreeIdForTab: () => undefined,
  onRenamed: () => {},
  getWorkspaceCreatedAt: () => undefined,
  getBaseRef: () => undefined,
  nativeReads: () => ({
    listSessions: async () => ({ sessionIds: [], hasUnreadable: false }),
    readFirst: async () => ({ kind: 'none' })
  })
}

const detached = (): GitReply => ({
  error: Object.assign(new Error('git exited 1'), { code: 1, stderr: '' })
})
const onBranch = (name: string) => (): GitReply => ({ stdout: `refs/heads/${name}\n` })
const symbolicRefCalls = () => h.gitCalls.filter((args) => args.includes('symbolic-ref')).length
const paused = (inc = incarnation) => isFirstWorkGenerationBackingOff(ID, inc)

function held(): { reply: () => Promise<GitReply>; release: (reply: GitReply) => void } {
  let release!: (reply: GitReply) => void
  const promise = new Promise<GitReply>((resolve) => (release = resolve))
  return { reply: () => promise, release }
}

const structuredTurn = () =>
  maybeAutoRenameWorkspaceOnFirstStructuredTurn(
    {
      sessionId: 'session-1',
      workspaceId: ID,
      agent: 'claude',
      status: 'working',
      latestPrompt: 'fix the login bug',
      updatedAt: 0
    },
    { replay: false },
    deps
  )!

async function hookTurn(): Promise<void> {
  const before = h.gitCalls.length
  h.hookListener!({
    paneKey: '',
    worktreeId: ID,
    payload: { state: 'working', prompt: 'fix the login bug' },
    isReplay: false
  })
  // The hook path is fire-and-forget behind a dynamic import; give it real turns to reach git.
  for (let i = 0; i < 50 && h.gitCalls.length === before; i++) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

const turns = async (n = 30) => {
  for (let i = 0; i < n; i++) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

let uninstallHook = () => {}
const attemptEvents: BranchAutoRenameAttemptEvent[] = []

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(T0)
  vi.stubEnv('ORCA_GIT_ADMISSION_DISABLED', '1')
  resetFirstWorkBranchRenameState()
  incarnation = 'incarnation-1'
  repoConnectionId = null
  renameErrors.length = 0
  attemptEvents.length = 0
  h.gitCalls = []
  h.reply = detached
  installFirstWorkAttemptNotifier((event) => attemptEvents.push(event))
  uninstallHook = installFirstWorkRenameHookSubscription(deps)
})

afterEach(() => {
  uninstallHook()
  installFirstWorkAttemptNotifier(() => {})
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

describe('automatic attempts without a checked-out branch', () => {
  it('probes once, skips git for 30 s counted from probe completion, on both event sources', async () => {
    const probe = held()
    h.reply = probe.reply
    const first = structuredTurn()
    await turns()
    vi.setSystemTime(T0 + 10_000) // the probe is slow; the window must not start at admission
    probe.release(detached())
    await first
    h.reply = detached

    vi.setSystemTime(T0 + 10_000 + 29_999)
    await structuredTurn()
    await hookTurn()
    expect(symbolicRefCalls()).toBe(1)

    vi.setSystemTime(T0 + 10_000 + 30_000)
    await hookTurn()
    await turns()
    expect(symbolicRefCalls()).toBe(2)
    // And the hook-path result re-armed a full interval.
    expect(paused()).toBe(true)
  })

  it('pauses a non-branch symbolic ref, but never an attached or unborn branch', async () => {
    h.reply = () => ({ stdout: 'refs/remotes/origin/main\n' })
    await structuredTurn()
    expect(paused()).toBe(true)

    resetFirstWorkBranchRenameState()
    // An unborn branch still prints its ref; a non-generated name settles instead of pausing.
    h.reply = onBranch('main')
    await structuredTurn()
    expect(paused()).toBe(false)
    expect(isFirstWorkRenameSettled(ID, incarnation)).toBe(true)
  })

  it('recovers after a failed lookup with one later event, silently and with no error badge', async () => {
    h.reply = () => ({ error: Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' }) })
    await structuredTurn()
    expect(paused()).toBe(true)

    // Git recovers inside the pause: events there still skip git, and nothing fires on expiry.
    h.reply = onBranch('feature/login')
    vi.setSystemTime(T0 + 29_999)
    await structuredTurn()
    expect(symbolicRefCalls()).toBe(1)
    const eventsBeforeExpiry = attemptEvents.length
    vi.setSystemTime(T0 + 30_000)
    await turns()
    expect(symbolicRefCalls()).toBe(1)
    expect(attemptEvents.length).toBe(eventsBeforeExpiry)
    await structuredTurn()
    expect(symbolicRefCalls()).toBe(2)
    expect(isFirstWorkRenameSettled(ID, incarnation)).toBe(true)
    expect(renameErrors.filter((error) => error !== null)).toEqual([])
  })

  it('leaves no pause when the attempt defers before the probe', async () => {
    repoConnectionId = 'ssh-1'
    await structuredTurn()
    expect(h.gitCalls).toEqual([])
    expect(paused()).toBe(false)
  })
})

describe('Try again', () => {
  it('clears the pause synchronously, and a no-branch result re-arms a full interval', async () => {
    pauseFirstWorkAutomaticAttempts(ID, incarnation, T0)
    vi.setSystemTime(T0 + 20_000)
    const retry = retryFirstWorkRename(ID, deps)
    expect(paused()).toBe(false)
    await retry
    expect(isFirstWorkGenerationBackingOff(ID, incarnation, T0 + 20_000 + 29_999)).toBe(true)
    expect(isFirstWorkGenerationBackingOff(ID, incarnation, T0 + 20_000 + 30_000)).toBe(false)
  })

  it('joins a running attempt after clearing; the joined no-branch result re-arms', async () => {
    const probe = held()
    h.reply = probe.reply
    const automatic = structuredTurn()
    await turns()
    pauseFirstWorkAutomaticAttempts(ID, incarnation, T0)
    const retry = retryFirstWorkRename(ID, deps)
    expect(paused()).toBe(false)
    vi.setSystemTime(T0 + 5_000)
    probe.release(detached())
    await automatic
    expect((await retry).outcome).toEqual({ kind: 'deferred', reason: 'interrupted' })
    expect(symbolicRefCalls()).toBe(1)
    expect(isFirstWorkGenerationBackingOff(ID, incarnation, T0 + 5_000 + 29_999)).toBe(true)
    expect(isFirstWorkGenerationBackingOff(ID, incarnation, T0 + 5_000 + 30_000)).toBe(false)
  })

  it('leaves the pause alone when Retry is rejected', async () => {
    pauseFirstWorkAutomaticAttempts(ID, incarnation, T0)
    const off = {
      ...deps,
      getSettings: () => ({ ...deps.getSettings(), autoRenameBranchFromWork: false })
    }
    await retryFirstWorkRename(ID, off)
    await retryFirstWorkRename(ID, { ...deps, readIncarnation: () => null })
    expect(paused()).toBe(true)
    expect(h.gitCalls).toEqual([])
  })

  it('leaves no pause when an attached Retry defers later', async () => {
    pauseFirstWorkAutomaticAttempts(ID, incarnation, T0)
    h.reply = (args) => (args.includes('symbolic-ref') ? onBranch('nautilus')() : { stdout: '' })
    const result = await retryFirstWorkRename(ID, deps)
    expect(result.outcome.kind).toBe('deferred')
    expect(paused()).toBe(false)
  })

  it('discards an old incarnation when a recreated workspace enters via Retry', async () => {
    pauseFirstWorkAutomaticAttempts(ID, incarnation, T0)
    incarnation = 'incarnation-2'
    h.reply = onBranch('feature/login')
    await retryFirstWorkRename(ID, deps)
    expect(paused('incarnation-1')).toBe(false)
    expect(paused()).toBe(false)
  })
})

describe('a held probe that outlives its workspace state', () => {
  async function startHeld() {
    const probe = held()
    h.reply = probe.reply
    const automatic = structuredTurn()
    await turns()
    const started = attemptEvents.find((event) => event.phase === 'started')!
    const waiter = waitForFirstWorkAttempt(ID, started.attemptId!)!
    return { probe, automatic, waiter }
  }

  it('Dismiss: the waiter gets its result, and the late completion leaves no pause', async () => {
    const { probe, automatic, waiter } = await startHeld()
    expect(dismissFirstWorkRename(ID, { ...deps, keepCurrentName: () => true })).toEqual({
      dismissed: true
    })
    probe.release(detached())
    await automatic
    expect((await waiter).outcome).toEqual({ kind: 'deferred', reason: 'interrupted' })
    expect(paused()).toBe(false)
    expect(isFirstWorkRenameSettled(ID, incarnation)).toBe(true)
  })

  it('replacement: the waiter gets its result, and the successor keeps its own pause', async () => {
    const { probe, automatic, waiter } = await startHeld()
    incarnation = 'incarnation-2'
    pauseFirstWorkAutomaticAttempts(ID, incarnation, T0)
    vi.setSystemTime(T0 + 10_000)
    probe.release(detached())
    await automatic
    expect((await waiter).attemptId).toBe(attemptEvents[0]!.attemptId)
    // Not re-armed by the old attempt: the successor's window still ends at T0 + 30 s.
    expect(isFirstWorkGenerationBackingOff(ID, incarnation, T0 + 29_999)).toBe(true)
    expect(isFirstWorkGenerationBackingOff(ID, incarnation, T0 + 30_000)).toBe(false)
  })
})

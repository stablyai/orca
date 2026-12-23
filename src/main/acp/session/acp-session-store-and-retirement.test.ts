import { describe, expect, it, vi } from 'vitest'
import type {
  AcpSessionStoreLaunchFields,
  AcpSharedServerRetireScope
} from '../launch/acp-launch-contract'
import {
  currentAcpLaunchAccount,
  prepareAcpLaunch
} from '../launch/acp-structured-launch-preparation'
import { acpChildLaunchAccountKey } from './acp-child-relay-open-work'
import type { AcpStructuredChild } from './children/acp-structured-child'
import {
  AcpUnpooledLoginTracker,
  disposeAcpUnpooledLoginTracker,
  ensureAcpUnpooledLoginTracker
} from './start/acp-unpooled-login-tracker'

describe('ACP per-chat session store hooks and unpooled login retirement', () => {
  it('prepares session store, refreshes queued direct-login launches without duplicating args, and releases on cancel', async () => {
    let directRev = 1
    const current = ''
    const commit1 = vi.fn(async () => undefined)
    const commit2 = vi.fn(async () => undefined)
    let storeRuns = 0
    const prepare = vi.fn(async () => ({ key: current, target: current }))
    const atLaunch = vi.fn(async () => {
      directRev = 2
      return current
    })
    const prepareSessionStore = vi.fn(async () => {
      storeRuns += 1
      return {
        args: ['--app-data-dir', `slot-${storeRuns}`],
        commitMigration: storeRuns === 1 ? commit1 : commit2
      }
    })
    const release = vi.fn(async () => undefined)
    const spec = {
      command: 'agy',
      account: { prepare },
      launchAccount: {
        atLaunch,
        current: () => current,
        target: () => current,
        directLoginRevision: () => directRev
      },
      prepareSessionStore
    }

    // 1. Initial preparation runs prepare + prepareSessionStore and appends slot args.
    const prepared = await prepareAcpLaunch(
      async (): Promise<
        AcpSessionStoreLaunchFields & {
          command: string
          args: string[]
          env: Record<string, string>
          spec: typeof spec
          release: typeof release
        }
      > => ({
        command: 'agy',
        args: ['acp'],
        env: {},
        spec,
        sessionId: 'chat-1',
        dataDirectory: '/tmp/orca',
        release
      }),
      () => undefined
    )
    expect(prepared.args).toEqual(['acp', '--app-data-dir', 'slot-1'])
    expect(prepared.commitSessionMigration).toBe(commit1)
    expect(prepared.preparedDirectLoginRevision).toBe(1)

    // 2. Queued direct-login launch detects bumped directLoginRevision via atLaunch(), refreshes
    //    both account + store, and replaces previous sessionStoreArgs without duplication.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reads only tested launch fields
    const asCurrent = prepared as unknown as Parameters<typeof currentAcpLaunchAccount>[0]
    const refreshed = await currentAcpLaunchAccount(asCurrent, () => undefined)
    expect(atLaunch).toHaveBeenCalledOnce()
    expect(prepare).toHaveBeenCalledTimes(2)
    expect(prepareSessionStore).toHaveBeenCalledTimes(2)
    expect(refreshed.args).toEqual(['acp', '--app-data-dir', 'slot-2'])
    expect(refreshed.commitSessionMigration).toBe(commit2)

    // 3. Foreign-auth launch skips direct-login refresh even if directLoginRevision bumps.
    directRev = 3
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reads only tested launch fields
    const asForeign = {
      ...refreshed,
      preparedAccount: { foreign: true as const }
    } as unknown as Parameters<typeof currentAcpLaunchAccount>[0]
    const foreign = await currentAcpLaunchAccount(asForeign, () => undefined)
    expect(foreign.commitSessionMigration).toBe(commit2)
    expect(prepareSessionStore).toHaveBeenCalledTimes(2)

    // 4. Cancellation after prepareSessionStore resolves inside currentAcpLaunchAccount releases files.
    let cancelled = false
    const releaseOnRefresh = vi.fn(async () => undefined)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reads only tested launch fields
    const cancellingLaunch = {
      ...refreshed,
      release: releaseOnRefresh,
      spec: {
        ...spec,
        prepareSessionStore: async () => {
          cancelled = true
          return { args: ['--app-data-dir', 'slot-3'] }
        }
      }
    } as unknown as Parameters<typeof currentAcpLaunchAccount>[0]
    await expect(
      currentAcpLaunchAccount(
        cancellingLaunch,
        () => {
          if (cancelled) {
            throw new Error('cancelled-after-store')
          }
        },
        { force: true }
      )
    ).rejects.toThrow('cancelled-after-store')
    expect(releaseOnRefresh).toHaveBeenCalledOnce()
  })

  it('skips staging resumeNativeId on pre-resume replacements and forwards discardSessionMigration', async () => {
    const seenResumeIds: (string | undefined)[] = []
    const discard = vi.fn(async () => undefined)
    const prepareSessionStore = vi.fn(async (input: { resumeNativeId?: string }) => {
      seenResumeIds.push(input.resumeNativeId)
      return { args: ['--app-data-dir', 'slot'], discardMigration: discard }
    })
    const makeLaunch = (
      cursor: string | undefined,
      poisoned?: boolean
    ): AcpSessionStoreLaunchFields & {
      command: string
      args: string[]
      env: Record<string, string>
      sessionId: string
      dataDirectory: string
      resume: { sessionId: string; cursor?: string; poisoned?: boolean }
      spec: {
        command: string
        account: Record<string, never>
        prepareSessionStore: typeof prepareSessionStore
        conversationBackend: {
          record: () => undefined
          replacementReasonBeforeResume: (c?: string) => 'mcp-servers-changed' | undefined
        }
      }
    } => ({
      command: 'agy',
      args: ['acp'],
      env: {},
      sessionId: 'chat-1',
      dataDirectory: '/tmp/orca',
      resume: { sessionId: 'old-conv', cursor, ...(poisoned ? { poisoned } : {}) },
      spec: {
        command: 'agy',
        account: {},
        prepareSessionStore,
        conversationBackend: {
          record: () => undefined,
          replacementReasonBeforeResume: (c?: string) =>
            c === 'pre-mcp' ? ('mcp-servers-changed' as const) : undefined
        }
      }
    })

    await prepareAcpLaunch(
      async () => makeLaunch('pre-mcp'),
      () => undefined
    )
    await prepareAcpLaunch(
      async () => makeLaunch('v2', true),
      () => undefined
    )
    const normal = await prepareAcpLaunch(
      async () => makeLaunch('v2'),
      () => undefined
    )
    expect(seenResumeIds).toEqual([undefined, undefined, 'old-conv'])
    expect(normal.discardSessionMigration).toBe(discard)
  })

  it('retires matching unpooled chats across scopes, mid-spawn races, and cleans up on exit/dispose', () => {
    const listeners = new Set<(scope: AcpSharedServerRetireScope) => void>()
    const retire = (scope: AcpSharedServerRetireScope) => listeners.forEach((fn) => fn(scope))
    const sessions = new Map<string, AcpStructuredChild>()
    type TrackerChildren = ConstructorParameters<typeof AcpUnpooledLoginTracker>[0]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tracker reads only sessions map
    const children = { sessions } as unknown as TrackerChildren
    const tracker = new AcpUnpooledLoginTracker(children, (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    })

    const makeSession = (sessionId: string) => {
      const exits: (() => void)[] = []
      const rawConnection = {
        shared: false,
        sharedServerLoginInvalidated: false,
        onExit: (fn: () => void) => exits.push(fn)
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tracker uses only onExit and identity
      const connection = rawConnection as unknown as Parameters<AcpUnpooledLoginTracker['track']>[1]
      const rawChild = { sessionId, connection, lane: {}, turns: {} }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: helper reads only these fields
      const child = rawChild as unknown as AcpStructuredChild
      return { child, connection, fireExit: () => exits.forEach((fn) => fn()) }
    }

    const a = makeSession('chat-a')
    const b = makeSession('chat-b')
    const direct = makeSession('chat-direct')
    const apiKey = makeSession('chat-apikey')
    const midSpawn = makeSession('chat-mid')

    sessions.set('chat-a', a.child)
    sessions.set('chat-b', b.child)
    sessions.set('chat-direct', direct.child)
    sessions.set('chat-apikey', apiKey.child)

    tracker.track('chat-a', a.connection, 'acct-a', false)
    tracker.track('chat-b', b.connection, 'acct-b', false)
    tracker.track('chat-direct', direct.connection, '', true)
    tracker.track('chat-apikey', apiKey.connection, undefined, false)
    tracker.track('chat-mid', midSpawn.connection, 'acct-a', false)

    // Account-scoped retire marks acct-a (live + mid-spawn) and leaves acct-b, direct, and API key.
    retire({ accountKey: 'acct-a' })
    expect(acpChildLaunchAccountKey(a.child, { target: () => 'acct-a' })).toBe('acct-a\0retired')
    expect(acpChildLaunchAccountKey(a.child, { target: () => null, current: () => null })).toBe(
      '\0retired'
    )
    expect(
      acpChildLaunchAccountKey(a.child, { target: () => null, current: () => 'acct-b' })
    ).toBeNull()
    expect(acpChildLaunchAccountKey(b.child, { target: () => 'acct-b' })).toBe('acct-b')
    expect(
      acpChildLaunchAccountKey(b.child, { target: () => null, current: () => null })
    ).toBeNull()
    expect(acpChildLaunchAccountKey(direct.child, { target: () => '' })).toBe('')
    expect(acpChildLaunchAccountKey(apiKey.child, { target: () => 'acct-a' })).toBe('acct-a')

    // Mid-spawn session inherits retired flag once published.
    sessions.set('chat-mid', midSpawn.child)
    tracker.applyPublished('chat-mid', midSpawn.child)
    expect(midSpawn.child.loginInvalidated).toBe(true)

    // 'direct' retires only direct-login chats.
    retire('direct')
    expect(acpChildLaunchAccountKey(direct.child, { target: () => '' })).toBe('\0retired')
    expect(acpChildLaunchAccountKey(b.child, { target: () => 'acct-b' })).toBe('acct-b')

    // Old connection exit does not untrack a replacement connection for the same sessionId.
    const bNext = makeSession('chat-b')
    sessions.set('chat-b', bNext.child)
    tracker.track('chat-b', bNext.connection, 'acct-b', false)
    b.fireExit()
    retire('all')
    expect(bNext.child.loginInvalidated).toBe(true)
    expect(apiKey.child.loginInvalidated).toBeUndefined()

    tracker.dispose()
    expect(listeners.size).toBe(0)

    // Disposed children never resubscribe if an in-flight start resumes after shutdown.
    const subscribe = (listener: (scope: AcpSharedServerRetireScope) => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
    disposeAcpUnpooledLoginTracker(children)
    expect(ensureAcpUnpooledLoginTracker(children, subscribe)).toBeUndefined()
    expect(listeners.size).toBe(0)
  })
})

import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  toSshExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf
} from '../../../../shared/window-ownership/window-claims'
import {
  parseOwnershipAgentLaunchAck,
  parseOwnershipAgentLaunchRequest,
  type OwnershipAgentLaunchAck,
  type OwnershipAgentLaunchRequest
} from '../../../../shared/window-ownership/window-ownership-contracts'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { createWindowOwnershipAgentLaunchHandler } from './window-ownership-agent-launch-listener'
import { resolveCreatedWorkspaceOtherOwner } from './window-ownership-created-elsewhere-toast'

const REPO_ID = 'repo-1'
const WS_KEY = `${REPO_ID}::/tmp/ws-1`

function makeRequest(requestId: string): OwnershipAgentLaunchRequest {
  return {
    requestId,
    workspace: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_KEY },
    payload: {
      kind: 'session-fork',
      repoId: REPO_ID,
      agent: 'claude',
      prompt: 'Continue from fork context'
    }
  }
}

describe('renderer owner agent launch handler invariants', () => {
  it('executes each requestId strictly once across concurrent and sequential duplicate deliveries', async () => {
    const replies: OwnershipAgentLaunchAck[] = []
    let executions = 0
    let releaseLoad: (() => void) | null = null

    const handler = createWindowOwnershipAgentLaunchHandler({
      isWorkspaceOwned: () => true,
      isWorkspaceReleasing: () => false,
      refreshOwnershipSnapshot: async () => {},
      ensureWorkspaceLoaded: () =>
        new Promise<boolean>((resolve) => {
          releaseLoad = () => resolve(true)
        }),
      executeLaunch: () => {
        executions += 1
        return { ok: true }
      },
      reply: (ack) => replies.push(ack)
    })

    const req = makeRequest('req-dedupe')
    const first = handler.handle(req)
    // Duplicate arrives while first delivery is still awaiting workspace load.
    const concurrentDuplicate = handler.handle(req)
    await concurrentDuplicate
    expect(replies).toEqual([{ requestId: 'req-dedupe', ok: true, alreadyHandled: true }])

    releaseLoad!()
    await first
    expect(executions).toBe(1)
    expect(replies).toEqual([
      { requestId: 'req-dedupe', ok: true, alreadyHandled: true },
      { requestId: 'req-dedupe', ok: true }
    ])

    // Sequential redelivery after completion also replies alreadyHandled without executing again.
    await handler.handle(req)
    expect(executions).toBe(1)
    expect(replies).toHaveLength(3)
    expect(replies[2]).toEqual({ requestId: 'req-dedupe', ok: true, alreadyHandled: true })
  })

  it('refuses with not_owner without poisoning requestId when workspace is releasing or moves mid-load', async () => {
    const replies: OwnershipAgentLaunchAck[] = []
    let executions = 0
    let owned = true
    let releasing = true

    const handler = createWindowOwnershipAgentLaunchHandler({
      isWorkspaceOwned: () => owned,
      isWorkspaceReleasing: () => releasing,
      refreshOwnershipSnapshot: async () => {},
      ensureWorkspaceLoaded: async () => {
        // Simulate ownership moving away while fetchWorktrees is in flight on attempt 2.
        if (replies.length === 1) {
          owned = false
        }
        return true
      },
      executeLaunch: () => {
        executions += 1
        return { ok: true }
      },
      reply: (ack) => replies.push(ack)
    })

    const req = makeRequest('req-bounce')

    // Attempt 1: workspace is mid-release -> must refuse without launching.
    await handler.handle(req)
    expect(executions).toBe(0)
    expect(replies[0]).toEqual({ requestId: 'req-bounce', ok: false, code: 'not_owner' })

    // Attempt 2: ownership moves away while worktrees are loading -> must refuse without launching.
    releasing = false
    await handler.handle(req)
    expect(executions).toBe(0)
    expect(replies[1]).toEqual({ requestId: 'req-bounce', ok: false, code: 'not_owner' })

    // Attempt 3: ownership returns to this window -> same requestId was not poisoned, executes once.
    owned = true
    await handler.handle(req)
    expect(executions).toBe(1)
    expect(replies[2]).toEqual({ requestId: 'req-bounce', ok: true })
  })

  it('validates launch request and ack codecs strictly', () => {
    expect(parseOwnershipAgentLaunchRequest(null)).toBeNull()
    expect(
      parseOwnershipAgentLaunchRequest({ requestId: '', workspace: {}, payload: {} })
    ).toBeNull()
    expect(
      parseOwnershipAgentLaunchRequest({
        requestId: 'r1',
        workspace: { hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WS_KEY },
        payload: { kind: 'unknown', repoId: REPO_ID }
      })
    ).toBeNull()
    expect(parseOwnershipAgentLaunchRequest(makeRequest('r1'))?.requestId).toBe('r1')

    expect(parseOwnershipAgentLaunchAck({ requestId: 'r1', ok: false, code: 'bogus' })).toBeNull()
    expect(
      parseOwnershipAgentLaunchAck({ requestId: 'r1', ok: true, alreadyHandled: true })
    ).toEqual({ requestId: 'r1', ok: true, alreadyHandled: true })
    expect(
      parseOwnershipAgentLaunchAck({
        requestId: 'r1',
        ok: false,
        code: 'launch_failed',
        message: 'boom'
      })
    ).toEqual({ requestId: 'r1', ok: false, code: 'launch_failed', message: 'boom' })
  })
})

describe('resolveCreatedWorkspaceOtherOwner host identity and paired-server resolution', () => {
  const originalWindow = globalThis.window

  beforeEach(() => {
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
    Object.defineProperty(globalThis, 'window', {
      value: { api: { ownership: { windowKey: MAIN_WINDOW_KEY } } },
      configurable: true,
      writable: true
    })
  })

  afterEach(() => {
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
    Object.defineProperty(globalThis, 'window', {
      value: originalWindow,
      configurable: true,
      writable: true
    })
  })

  it('preserves remote fallback hostId when created.worktree.hostId is omitted (remote fork nit)', () => {
    const sshHost = toSshExecutionHostId('prod-box')
    const target = resolveCreatedWorkspaceOtherOwner(
      {
        worktree: { id: WS_KEY },
        ownerWindowKey: 'win-2'
      },
      sshHost,
      { repoId: REPO_ID }
    )
    expect(target).toEqual({
      ownerWindowKey: 'win-2',
      ref: { hostId: sshHost, workspaceKey: WS_KEY },
      workspace: workspaceIdentityOf(sshHost, WS_KEY)
    })
  })

  it('resolves paired-server project owner from desktop snapshot when remote create omits ownerWindowKey', () => {
    const runtimeHost = toRuntimeExecutionHostId('env-remote-1')
    setWindowOwnershipSnapshot({
      claims: [
        {
          windowKey: 'win-remote-proj',
          windowNumber: 2,
          claims: [{ kind: 'project', hostId: runtimeHost, repoId: REPO_ID }]
        }
      ],
      ownerByWorkspace: {}
    })

    const target = resolveCreatedWorkspaceOtherOwner(
      { worktree: { id: WS_KEY, hostId: runtimeHost, repoId: REPO_ID } },
      runtimeHost,
      { repoId: REPO_ID }
    )
    expect(target).toEqual({
      ownerWindowKey: 'win-remote-proj',
      ref: { hostId: runtimeHost, workspaceKey: WS_KEY },
      workspace: workspaceIdentityOf(runtimeHost, WS_KEY)
    })
  })
})

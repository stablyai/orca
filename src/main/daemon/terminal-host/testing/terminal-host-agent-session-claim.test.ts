import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_SESSION_CLAIM_DIGEST_VERSION } from '../../../../shared/agent-session/lifecycle/operations/agent-session-host-authority'
import { ClaimedAgentPtyOwnerRegistry } from '../../../../shared/agent-session/lifecycle/leases/claimed-agent-pty-owner'
import { SessionNotFoundError } from '../../protocol/daemon-errors'
import type { SubprocessHandle } from '../../sessions/session-subprocess-handle'
import { TerminalHost } from '../terminal-host'
import {
  createOrAttachClaimedAgentSession,
  type InternalCreateOrAttachOptions
} from '../terminal-host-agent-session-claim'
import type { CreateOrAttachResult } from '../terminal-host-create-contract'

const CLAIM = {
  digestVersion: AGENT_SESSION_CLAIM_DIGEST_VERSION,
  keyId: 'key-1',
  identityDigest: 'identity-digest-1',
  worktreeScopeDigest: 'scope-digest-1',
  agent: 'claude' as const
}

const SURFACE = {
  worktreeId: 'folder:ws',
  tabId: 'tab-1',
  leafId: '11111111-1111-4111-8111-111111111111',
  terminalHandle: 'term_1'
}

function makeOptions(sessionId: string): InternalCreateOrAttachOptions {
  return {
    sessionId,
    cols: 80,
    rows: 24,
    agentSessionEnsure: { claim: CLAIM, surface: SURFACE },
    streamClient: {
      onData: () => {},
      onExit: () => {}
    }
  }
}

function makeCreateResult(incarnationId: string): CreateOrAttachResult {
  return {
    isNew: true,
    snapshot: null,
    pid: 1234,
    shellState: 'ready',
    wslDistro: null,
    attachToken: Symbol(incarnationId),
    incarnationId
  }
}

function makeFakeSubprocess(
  pid: number,
  opts: { onKill?: (exit: (code: number) => void) => void } = {}
): SubprocessHandle {
  let exitCb: ((code: number) => void) | undefined
  const exit = (code: number): void => exitCb?.(code)
  return {
    pid,
    getForegroundProcess: () => 'claude',
    observeForeground: async () => ({
      verdict: 'observed',
      source: 'pty-master',
      foregroundKind: 'non-shell',
      processName: 'claude'
    }),
    write: vi.fn(),
    resize: vi.fn(),
    kill: vi.fn(() => {
      if (opts.onKill) {
        opts.onKill(exit)
      } else {
        exit(0)
      }
    }),
    terminateOwnedTree: () => 'unavailable',
    forceKill: vi.fn(() => exit(137)),
    signal: vi.fn(),
    onData: vi.fn(),
    onExit: (cb) => {
      exitCb = cb
    },
    dispose: vi.fn()
  }
}

describe('claimed agent session tombstone and exit race handling', () => {
  const hosts: TerminalHost[] = []

  afterEach(async () => {
    for (const host of hosts.splice(0)) {
      await host.dispose()
    }
  })

  it('evicts a dead adopted owner once when attachOnly hits SessionNotFoundError and creates fresh', async () => {
    const owners = new ClaimedAgentPtyOwnerRegistry()
    owners.register({
      claim: CLAIM,
      generation: 'gen-old',
      phase: 'live',
      ptyId: 'pty-old',
      surface: SURFACE
    })
    const calls: { sessionId: string; attachOnly?: boolean }[] = []

    const result = await createOrAttachClaimedAgentSession({
      options: makeOptions('pty-new'),
      owners,
      isLive: () => true,
      createOrAttach: async (options) => {
        calls.push({ sessionId: options.sessionId, attachOnly: options.attachOnly })
        if (options.attachOnly && options.sessionId === 'pty-old') {
          throw new SessionNotFoundError(options.sessionId)
        }
        return makeCreateResult('inc-new')
      }
    })

    expect(calls).toEqual([
      { sessionId: 'pty-old', attachOnly: true },
      { sessionId: 'pty-new', attachOnly: undefined }
    ])
    expect(result.isNew).toBe(true)
    expect(result.agentSessionEnsure?.disposition).toBe('created')
    expect(result.agentSessionEnsure?.owner.ptyId).toBe('pty-new')
  })

  it('bounds eviction retry to a single attempt instead of looping when adopted attach keeps failing', async () => {
    const owners = new ClaimedAgentPtyOwnerRegistry()
    const registerDeadOwner = (ptyId: string, generation: string) =>
      owners.register({
        claim: CLAIM,
        generation,
        phase: 'live',
        ptyId,
        surface: SURFACE
      })
    registerDeadOwner('pty-old-1', 'gen-1')
    let attachAttempts = 0

    await expect(
      createOrAttachClaimedAgentSession({
        options: makeOptions('pty-new'),
        owners,
        isLive: () => true,
        createOrAttach: async (options) => {
          if (options.attachOnly) {
            attachAttempts += 1
            if (attachAttempts === 1) {
              // Another dying owner slips in before the single retry.
              owners.release('pty-old-1', 'gen-1')
              registerDeadOwner('pty-old-2', 'gen-2')
            }
            throw new SessionNotFoundError(options.sessionId)
          }
          return makeCreateResult('inc-new')
        }
      })
    ).rejects.toThrow(SessionNotFoundError)
    expect(attachAttempts).toBe(2)
  })

  it('treats an owner undergoing active kill teardown before exit lands as non-live and spawns a fresh session', async () => {
    const spawnSubprocess = vi.fn(() =>
      makeFakeSubprocess(0, {
        // Keep the subprocess alive after kill() to exercise the pre-exit teardown window.
        onKill: () => {}
      })
    )
    const host = new TerminalHost({ spawnSubprocess })
    hosts.push(host)

    const initial = await host.createOrAttach(makeOptions('pty-old'))
    expect(initial.isNew).toBe(true)
    expect(initial.agentSessionEnsure?.owner.ptyId).toBe('pty-old')

    const killing = host.kill('pty-old')

    const replacement = await host.createOrAttach(makeOptions('pty-new'))
    await killing

    expect(replacement.isNew).toBe(true)
    expect(replacement.agentSessionEnsure?.disposition).toBe('created')
    expect(replacement.agentSessionEnsure?.owner.ptyId).toBe('pty-new')
    expect(spawnSubprocess).toHaveBeenCalledTimes(2)
  })

  it('preserves and adopts the original live owner when subprocess.kill rejects despite a kill tombstone', async () => {
    const spawnSubprocess = vi.fn(() =>
      makeFakeSubprocess(0, {
        onKill: () => {
          throw new Error('EPERM')
        }
      })
    )
    const host = new TerminalHost({ spawnSubprocess })
    hosts.push(host)

    const initial = await host.createOrAttach(makeOptions('pty-old'))
    expect(initial.isNew).toBe(true)
    expect(initial.agentSessionEnsure?.owner.ptyId).toBe('pty-old')

    let killError: unknown
    try {
      await host.kill('pty-old')
    } catch (error) {
      killError = error
    }
    expect(killError).toBeInstanceOf(Error)
    expect((killError as Error).message).toBe('EPERM')
    expect(host.isKilled('pty-old')).toBe(true)

    const adopted = await host.createOrAttach(makeOptions('pty-new'))
    expect(adopted.isNew).toBe(false)
    expect(adopted.agentSessionEnsure?.disposition).toBe('adopted')
    expect(adopted.agentSessionEnsure?.owner.ptyId).toBe('pty-old')
    expect(spawnSubprocess).toHaveBeenCalledTimes(1)
  })
})

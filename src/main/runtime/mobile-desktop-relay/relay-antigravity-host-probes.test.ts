import { describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { getDefaultSourceControlAiSettings } from '../../../shared/source-control/ai/settings/source-control-ai-settings'
import {
  ANTIGRAVITY_CONFIGURED_MODEL_RUNTIME_CAPABILITY,
  ANTIGRAVITY_HEADLESS_GENERATION_UPDATE_REQUIRED_MESSAGE
} from '../../../shared/source-control/runtime/source-control-runtime-capabilities'
import type { RemoteRuntimePassthroughSocket } from '../../../shared/remote-runtime/remote-runtime-passthrough-socket'
import type { MobileDesktopRelayHost, MobileDesktopRelayHosts } from './mobile-desktop-relay-hosts'
import { RelayedPhoneReplies, withRelayedDesktopDefaults } from './relayed-phone-frames'
import {
  RELAY_ANTIGRAVITY_PREFLIGHT_TIMEOUT_MS,
  verifyRelayedAntigravityGeneration
} from './relay-antigravity-generation'

const SentFrameSchema = z.looseObject({ id: z.string(), method: z.string() })
const RepoShowParamsSchema = z.looseObject({
  repo: z.string().optional(),
  repoHostId: z.string().optional()
})

type MockHostRepo = { id: string; hostId?: string; sourceControlAi?: unknown }

const MOCK_HOST: MobileDesktopRelayHost = {
  environmentId: 'env-1',
  fence: '1\0rt-1',
  pairingRevision: 1,
  pairing: {
    v: 2,
    endpoint: 'ws://127.0.0.1:1',
    deviceToken: 'd'.repeat(48),
    publicKeyB64: 'pk',
    scope: 'runtime'
  }
}

function stampGenerationFrame(
  id: string,
  worktree: string,
  agentId: 'claude' | 'antigravity'
): string {
  return withRelayedDesktopDefaults(
    JSON.stringify({ id, method: 'git.generateCommitMessage', params: { worktree } }),
    'git.generateCommitMessage',
    'env-1',
    'phone-1',
    {
      nativeChatDefault: () => false,
      sourceControlAiSettings: () => ({
        sourceControlAi: { ...getDefaultSourceControlAiSettings(), agentId }
      }),
      phoneConnectionMode: () => 'automatic'
    }
  )
}

function createDesktopHosts(
  hostRepos: readonly MockHostRepo[],
  calls: { method: string; params: unknown; expected?: unknown }[]
): Pick<MobileDesktopRelayHosts, 'call'> {
  return {
    call: async (_host, method, params, options) => {
      calls.push({ method, params, expected: options?.expected })
      if (method !== 'repo.show') {
        return {
          id: 'unexpected',
          ok: false,
          error: { code: 'method_not_found', message: 'method_not_found' },
          _meta: { runtimeId: 'rt-1' }
        }
      }
      const parsedParams = RepoShowParamsSchema.safeParse(params)
      const repoSelector = parsedParams.success ? (parsedParams.data.repo ?? '') : ''
      const targetId = repoSelector.startsWith('id:') ? repoSelector.slice(3) : repoSelector
      const targetHostId = parsedParams.success ? parsedParams.data.repoHostId : undefined
      const matches = hostRepos.filter(
        (repo) =>
          repo.id === targetId &&
          (targetHostId === undefined || (repo.hostId ?? 'local') === targetHostId)
      )
      if (matches.length === 1) {
        return { id: 'show', ok: true, result: { repo: matches[0] }, _meta: { runtimeId: 'rt-1' } }
      }
      if (matches.length > 1) {
        return {
          id: 'show',
          ok: false,
          error: { code: 'selector_ambiguous', message: 'selector_ambiguous' },
          _meta: { runtimeId: 'rt-1' }
        }
      }
      return {
        id: 'show',
        ok: false,
        error: { code: 'repo_not_found', message: 'repo_not_found' },
        _meta: { runtimeId: 'rt-1' }
      }
    }
  }
}

function createMobileScopeSocket(
  replies: RelayedPhoneReplies,
  sent: Record<string, unknown>[],
  options: { repoListReply?: Record<string, unknown> } = {}
): RemoteRuntimePassthroughSocket {
  return {
    send: (frame: string) => {
      const parsed = SentFrameSchema.parse(JSON.parse(frame))
      sent.push(parsed)
      if (parsed.method === 'status.get') {
        queueMicrotask(() => {
          replies.text(
            JSON.stringify({
              id: parsed.id,
              ok: true,
              result: {
                capabilities: [ANTIGRAVITY_CONFIGURED_MODEL_RUNTIME_CAPABILITY],
                runtimeId: 'rt-1'
              },
              _meta: { runtimeId: 'rt-1' }
            })
          )
        })
      } else if (parsed.method === 'repo.show') {
        // Real mobile-scope delegated sockets forbid repo.show on legacy hosts.
        queueMicrotask(() => {
          replies.text(
            JSON.stringify({
              id: parsed.id,
              ok: false,
              error: {
                code: 'forbidden',
                message: "Method 'repo.show' is not available to mobile clients"
              }
            })
          )
        })
      } else if (parsed.method === 'repo.list') {
        queueMicrotask(() => {
          replies.text(
            JSON.stringify(
              options.repoListReply
                ? { id: parsed.id, ...options.repoListReply }
                : { id: parsed.id, ok: true, result: { repos: [] } }
            )
          )
        })
      } else if (parsed.method === 'worktree.show') {
        queueMicrotask(() => {
          replies.text(
            JSON.stringify({
              id: parsed.id,
              ok: true,
              result: { worktree: { id: 'repo-1::/w', repoId: 'repo-1', hostId: 'local' } }
            })
          )
        })
      }
      return true
    },
    close: () => {}
  }
}

describe('legacy host Antigravity preflight probes (STA-21575)', () => {
  it('resolves non-id worktree selectors via mobile worktree.show then desktop repo.show without repo.list', async () => {
    const replies = new RelayedPhoneReplies(() => 1)
    const sent: Record<string, unknown>[] = []
    const desktopCalls: { method: string; params: unknown; expected?: unknown }[] = []
    const socket = createMobileScopeSocket(replies, sent)
    const hosts = createDesktopHosts(
      [
        {
          id: 'repo-1',
          hostId: 'local',
          sourceControlAi: { actionOverrides: { commitMessage: { agentId: 'claude' } } }
        }
      ],
      desktopCalls
    )

    await expect(
      verifyRelayedAntigravityGeneration({
        method: 'git.generateCommitMessage',
        frame: stampGenerationFrame('g-path-selector', '/w', 'antigravity'),
        socket,
        replies,
        hosts,
        host: MOCK_HOST,
        isCurrent: () => true,
        timeoutMs: 15_000
      })
    ).resolves.toBeUndefined()
    expect(sent.map((frame) => frame.method)).toEqual(['status.get', 'worktree.show'])
    expect(desktopCalls).toEqual([
      {
        method: 'repo.show',
        params: { repo: 'id:repo-1', repoHostId: 'local' },
        expected: { pairingRevision: 1, runtimeId: 'rt-1' }
      }
    ])
  })

  it('narrows ambiguous multi-host desktop repo.show via mobile worktree.show hostId', async () => {
    const replies = new RelayedPhoneReplies(() => 1)
    const sent: Record<string, unknown>[] = []
    const desktopCalls: { method: string; params: unknown; expected?: unknown }[] = []
    const socket = createMobileScopeSocket(replies, sent)
    const hosts = createDesktopHosts(
      [
        {
          id: 'repo-1',
          hostId: 'local',
          sourceControlAi: { actionOverrides: { commitMessage: { agentId: 'antigravity' } } }
        },
        {
          id: 'repo-1',
          hostId: 'ssh:box-2',
          sourceControlAi: { actionOverrides: { commitMessage: { agentId: 'claude' } } }
        }
      ],
      desktopCalls
    )

    await expect(
      verifyRelayedAntigravityGeneration({
        method: 'git.generateCommitMessage',
        frame: stampGenerationFrame('g-ambiguous', 'id:repo-1::/w', 'claude'),
        socket,
        replies,
        hosts,
        host: MOCK_HOST,
        isCurrent: () => true,
        timeoutMs: 15_000
      })
    ).rejects.toThrow(ANTIGRAVITY_HEADLESS_GENERATION_UPDATE_REQUIRED_MESSAGE)
    expect(sent.map((frame) => frame.method)).toEqual(['status.get', 'worktree.show'])
    expect(desktopCalls).toEqual([
      {
        method: 'repo.show',
        params: { repo: 'id:repo-1' },
        expected: { pairingRevision: 1, runtimeId: 'rt-1' }
      },
      {
        method: 'repo.show',
        params: { repo: 'id:repo-1', repoHostId: 'local' },
        expected: { pairingRevision: 1, runtimeId: 'rt-1' }
      }
    ])
  })

  it('deduplicates concurrent in-flight desktop repo.show probes per link and isolates caller cancellation', async () => {
    const replies = new RelayedPhoneReplies(() => 1)
    const releaseRepoShow: (() => void)[] = []
    let desktopCallCount = 0
    const hosts: Pick<MobileDesktopRelayHosts, 'call'> = {
      call: () => {
        desktopCallCount += 1
        return new Promise((resolve) => {
          releaseRepoShow.push(() =>
            resolve({
              id: 'show',
              ok: true,
              result: { repo: { id: 'repo-1' } },
              _meta: { runtimeId: 'rt-1' }
            })
          )
        })
      }
    }
    const socket = createMobileScopeSocket(replies, [])
    const stamped = stampGenerationFrame('g-dedupe', 'id:repo-1::/w', 'claude')
    const capabilityCache = { antigravityHeadlessSupported: false, hostRuntimeId: 'rt-1' }
    const callerAAbort = new AbortController()
    const connectionAbort = new AbortController()
    const first = verifyRelayedAntigravityGeneration({
      method: 'git.generateCommitMessage',
      frame: stamped,
      socket,
      replies,
      hosts,
      host: MOCK_HOST,
      isCurrent: () => true,
      timeoutMs: 15_000,
      capabilityCache,
      signal: callerAAbort.signal,
      connectionSignal: connectionAbort.signal
    })
    const second = verifyRelayedAntigravityGeneration({
      method: 'git.generateCommitMessage',
      frame: stamped,
      socket,
      replies,
      hosts,
      host: MOCK_HOST,
      isCurrent: () => true,
      timeoutMs: 15_000,
      capabilityCache,
      connectionSignal: connectionAbort.signal
    })

    await vi.waitFor(() => expect(releaseRepoShow).toHaveLength(1))
    expect(desktopCallCount).toBe(1)

    callerAAbort.abort()
    await expect(first).rejects.toThrow('The relayed request was cancelled.')
    releaseRepoShow[0]()
    await expect(second).resolves.toBeUndefined()
  })

  it('allows valid Claude generation on a legacy host whose mobile repo.list exceeds 4 MiB and mobile repo.show is forbidden', async () => {
    const replies = new RelayedPhoneReplies(() => 1)
    const sent: Record<string, unknown>[] = []
    const desktopCalls: { method: string; params: unknown; expected?: unknown }[] = []
    const socket = createMobileScopeSocket(replies, sent, {
      repoListReply: {
        ok: false,
        error: {
          code: 'reply_too_large',
          message:
            'The result (5.2 MB) is larger than the 4.0 MB a remote connection can carry in one reply.'
        }
      }
    })
    const hosts = createDesktopHosts([{ id: 'repo-1' }], desktopCalls)

    await expect(
      verifyRelayedAntigravityGeneration({
        method: 'git.generateCommitMessage',
        frame: stampGenerationFrame('g-large-catalog', 'id:repo-1::/w', 'claude'),
        socket,
        replies,
        hosts,
        host: MOCK_HOST,
        isCurrent: () => true,
        timeoutMs: 15_000
      })
    ).resolves.toBeUndefined()
    // Mobile socket never receives repo.show (forbidden) or repo.list (>4 MiB); desktop runtime channel answers repo.show.
    expect(sent.map((frame) => frame.method)).toEqual(['status.get'])
    expect(desktopCalls).toEqual([
      {
        method: 'repo.show',
        params: { repo: 'id:repo-1' },
        expected: { pairingRevision: 1, runtimeId: 'rt-1' }
      }
    ])
  })

  it('falls back to mobile repo.list if desktop repo.show answers forbidden or method_not_found', async () => {
    const replies = new RelayedPhoneReplies(() => 1)
    const sent: Record<string, unknown>[] = []
    const socket = createMobileScopeSocket(replies, sent, {
      repoListReply: {
        ok: true,
        result: {
          repos: [
            {
              id: 'repo-1',
              sourceControlAi: { actionOverrides: { commitMessage: { agentId: 'antigravity' } } }
            }
          ]
        }
      }
    })
    const hosts: Pick<MobileDesktopRelayHosts, 'call'> = {
      call: async () => ({
        id: 'show',
        ok: false,
        error: { code: 'forbidden', message: 'forbidden' },
        _meta: { runtimeId: 'rt-1' }
      })
    }

    await expect(
      verifyRelayedAntigravityGeneration({
        method: 'git.generateCommitMessage',
        frame: stampGenerationFrame('g-fallback', 'id:repo-1::/w', 'claude'),
        socket,
        replies,
        hosts,
        host: MOCK_HOST,
        isCurrent: () => true,
        timeoutMs: 15_000
      })
    ).rejects.toThrow(ANTIGRAVITY_HEADLESS_GENERATION_UPDATE_REQUIRED_MESSAGE)
    expect(sent.map((frame) => frame.method)).toEqual(['status.get', 'repo.list'])
  })

  it('allows valid Claude generation when cold status.get + repo.show take 6s total, and still caps hung probes', async () => {
    vi.useFakeTimers()
    try {
      const replies = new RelayedPhoneReplies(() => 1)
      const releaseStatus: (() => void)[] = []
      const releaseRepoShow: (() => void)[] = []
      const socket: RemoteRuntimePassthroughSocket = {
        send: (frame: string) => {
          const parsed = SentFrameSchema.parse(JSON.parse(frame))
          if (parsed.method === 'status.get') {
            releaseStatus.push(() => {
              replies.text(
                JSON.stringify({
                  id: parsed.id,
                  ok: true,
                  result: {
                    capabilities: [ANTIGRAVITY_CONFIGURED_MODEL_RUNTIME_CAPABILITY],
                    runtimeId: 'rt-1'
                  }
                })
              )
            })
          }
          return true
        },
        close: () => {}
      }
      const hosts: Pick<MobileDesktopRelayHosts, 'call'> = {
        call: () =>
          new Promise((resolve) => {
            releaseRepoShow.push(() =>
              resolve({
                id: 'show',
                ok: true,
                result: { repo: { id: 'repo-1' } },
                _meta: { runtimeId: 'rt-1' }
              })
            )
          })
      }

      const slowOk = verifyRelayedAntigravityGeneration({
        method: 'git.generateCommitMessage',
        frame: stampGenerationFrame('g-slow-legacy', 'id:repo-1::/w', 'claude'),
        socket,
        replies,
        hosts,
        host: MOCK_HOST,
        isCurrent: () => true,
        timeoutMs: 15_000
      })
      await vi.advanceTimersByTimeAsync(3_500)
      releaseStatus.shift()!()
      await vi.advanceTimersByTimeAsync(2_500)
      expect(releaseRepoShow).toHaveLength(1)
      releaseRepoShow.shift()!()
      await expect(slowOk).resolves.toBeUndefined()

      const hung = verifyRelayedAntigravityGeneration({
        method: 'git.generateCommitMessage',
        frame: stampGenerationFrame('g-hung', 'id:repo-1::/w', 'claude'),
        socket,
        replies,
        hosts,
        host: MOCK_HOST,
        isCurrent: () => true,
        timeoutMs: 15_000
      })
      const hungRejection = expect(hung).rejects.toThrow(
        'Timed out confirming the executing Orca server.'
      )
      await vi.advanceTimersByTimeAsync(4_000)
      releaseStatus.shift()!()
      await vi.advanceTimersByTimeAsync(RELAY_ANTIGRAVITY_PREFLIGHT_TIMEOUT_MS - 4_000)
      await hungRejection
    } finally {
      vi.useRealTimers()
    }
  })

  it('fails closed when worktree.show returns transient selector_not_found instead of skipping repo overrides', async () => {
    const replies = new RelayedPhoneReplies(() => 1)
    const socket: RemoteRuntimePassthroughSocket = {
      send: (frame: string) => {
        const parsed = SentFrameSchema.parse(JSON.parse(frame))
        if (parsed.method === 'status.get') {
          queueMicrotask(() => {
            replies.text(
              JSON.stringify({
                id: parsed.id,
                ok: true,
                result: { capabilities: [ANTIGRAVITY_CONFIGURED_MODEL_RUNTIME_CAPABILITY] }
              })
            )
          })
        } else if (parsed.method === 'worktree.show') {
          queueMicrotask(() => {
            replies.text(
              JSON.stringify({
                id: parsed.id,
                ok: false,
                error: { code: 'selector_not_found', message: 'selector_not_found' }
              })
            )
          })
        }
        return true
      },
      close: () => {}
    }

    await expect(
      verifyRelayedAntigravityGeneration({
        method: 'git.generateCommitMessage',
        frame: stampGenerationFrame('g-transient-miss', '/w', 'claude'),
        socket,
        replies,
        hosts: createDesktopHosts([], []),
        host: MOCK_HOST,
        isCurrent: () => true,
        timeoutMs: 15_000
      })
    ).rejects.toThrow('Unable to confirm the executing Orca server. Try again.')
  })
})

import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { getDefaultSourceControlAiSettings } from '../../../shared/source-control/ai/settings/source-control-ai-settings'
import {
  ANTIGRAVITY_CONFIGURED_MODEL_RUNTIME_CAPABILITY,
  ANTIGRAVITY_HEADLESS_GENERATION_RUNTIME_CAPABILITY,
  ANTIGRAVITY_HEADLESS_GENERATION_UPDATE_REQUIRED_MESSAGE,
  SOURCE_CONTROL_RUNTIME_CAPABILITIES
} from '../../../shared/source-control/runtime/source-control-runtime-capabilities'
import { DELEGATED_MOBILE_DEVICES_RUNTIME_CAPABILITY } from '../../../shared/remote-runtime/pairing/delegated-mobile-device-contract'
import type { RemoteRuntimePassthroughSocket } from '../../../shared/remote-runtime/remote-runtime-passthrough-socket'
import { MobileDesktopRelay } from './mobile-desktop-relay'
import type { MobileDesktopRelayHost, MobileDesktopRelayHosts } from './mobile-desktop-relay-hosts'
import type { RelayedPhone } from './mobile-desktop-relay-link'
import { RelayedPhoneReplies, withRelayedDesktopDefaults } from './relayed-phone-frames'
import { RelayedPhoneServers } from './relayed-phone-servers'
import {
  RELAY_ANTIGRAVITY_PREFLIGHT_TIMEOUT_MS,
  verifyRelayedAntigravityGeneration
} from './relay-antigravity-generation'

const mocks = vi.hoisted(() => ({
  openSocket: vi.fn()
}))

vi.mock('./relayed-phone-socket', () => ({
  openRelayedPhoneSocket: mocks.openSocket
}))

const PHONE_TOKEN = 'p'.repeat(48)
const HOST_TOKEN = 'h'.repeat(48)
const SentFrameSchema = z.looseObject({ id: z.string(), method: z.string() })
const ReplyFrameSchema = z.record(z.string(), z.unknown())

type MockHostRepo = { id: string; sourceControlAi?: unknown }

function createMockSocket(
  replies: RelayedPhoneReplies,
  hostCapabilities: readonly string[],
  sentFrames: Record<string, unknown>[],
  hostRepos: readonly MockHostRepo[] = []
): RemoteRuntimePassthroughSocket {
  return {
    send: (frame: string) => {
      const parsed = SentFrameSchema.parse(JSON.parse(frame))
      sentFrames.push(parsed)
      if (parsed.method === 'status.get') {
        queueMicrotask(() => {
          replies.text(
            JSON.stringify({
              id: parsed.id,
              ok: true,
              result: { capabilities: [...hostCapabilities] }
            })
          )
        })
      } else if (parsed.method === 'repo.list') {
        queueMicrotask(() => {
          replies.text(
            JSON.stringify({
              id: parsed.id,
              ok: true,
              result: { repos: [...hostRepos] }
            })
          )
        })
      } else if (parsed.method === 'worktree.show') {
        queueMicrotask(() => {
          replies.text(
            JSON.stringify({
              id: parsed.id,
              ok: true,
              result: { worktree: { id: 'repo-1::/w', repoId: 'repo-1' } }
            })
          )
        })
      }
      return true
    },
    close: () => {}
  }
}

describe('verifyRelayedAntigravityGeneration', () => {
  it('gates desktop-stamped Antigravity frames against v1.4.286 hosts and allows supported hosts', async () => {
    const replies = new RelayedPhoneReplies(() => 1)
    const sent: Record<string, unknown>[] = []
    const stamped = withRelayedDesktopDefaults(
      JSON.stringify({
        id: 'g1',
        method: 'git.generateCommitMessage',
        params: { worktree: 'id:repo-1::/w' }
      }),
      'git.generateCommitMessage',
      'env-1',
      'phone-1',
      {
        nativeChatDefault: () => false,
        sourceControlAiSettings: () => ({
          sourceControlAi: {
            ...getDefaultSourceControlAiSettings(),
            agentId: 'antigravity',
            selectedModelByAgent: { antigravity: 'gemini-3-pro' }
          }
        }),
        phoneConnectionMode: () => 'automatic'
      }
    )

    await expect(
      verifyRelayedAntigravityGeneration({
        method: 'git.generateCommitMessage',
        frame: stamped,
        socket: createMockSocket(replies, [ANTIGRAVITY_CONFIGURED_MODEL_RUNTIME_CAPABILITY], sent),
        replies,
        isCurrent: () => true,
        timeoutMs: 1_000
      })
    ).rejects.toThrow(ANTIGRAVITY_HEADLESS_GENERATION_UPDATE_REQUIRED_MESSAGE)
    expect(sent.map((frame) => frame.method)).toEqual(['status.get', 'repo.list'])

    const supportedSent: Record<string, unknown>[] = []
    await expect(
      verifyRelayedAntigravityGeneration({
        method: 'git.generateCommitMessage',
        frame: stamped,
        socket: createMockSocket(replies, SOURCE_CONTROL_RUNTIME_CAPABILITIES, supportedSent),
        replies,
        isCurrent: () => true,
        timeoutMs: 1_000
      })
    ).resolves.toBeUndefined()
    expect(supportedSent.map((frame) => frame.method)).toEqual(['status.get'])
  })

  it('refuses a v1.4.286 host when its repo override selects Antigravity even if desktop uses Claude', async () => {
    const replies = new RelayedPhoneReplies(() => 1)
    const sent: Record<string, unknown>[] = []
    const stamped = withRelayedDesktopDefaults(
      JSON.stringify({
        id: 'g-repo',
        method: 'git.generatePullRequestFields',
        params: { worktree: 'id:repo-1::/w', base: 'main', title: '', body: '', draft: false }
      }),
      'git.generatePullRequestFields',
      'env-1',
      'phone-1',
      {
        nativeChatDefault: () => false,
        sourceControlAiSettings: () => ({
          sourceControlAi: { ...getDefaultSourceControlAiSettings(), agentId: 'claude' }
        }),
        phoneConnectionMode: () => 'automatic'
      }
    )

    await expect(
      verifyRelayedAntigravityGeneration({
        method: 'git.generatePullRequestFields',
        frame: stamped,
        socket: createMockSocket(replies, [ANTIGRAVITY_CONFIGURED_MODEL_RUNTIME_CAPABILITY], sent, [
          {
            id: 'repo-1',
            sourceControlAi: {
              actionOverrides: {
                pullRequest: { agentId: 'antigravity', commandInputTemplate: 'Write PR' }
              }
            }
          }
        ]),
        replies,
        isCurrent: () => true,
        timeoutMs: 1_000
      })
    ).rejects.toThrow(ANTIGRAVITY_HEADLESS_GENERATION_UPDATE_REQUIRED_MESSAGE)
    expect(sent.map((frame) => frame.method)).toEqual(['status.get', 'repo.list'])
  })

  it('allows a v1.4.286 host when desktop uses Claude and the host repo has no Antigravity override', async () => {
    const replies = new RelayedPhoneReplies(() => 1)
    const sent: Record<string, unknown>[] = []
    const stamped = withRelayedDesktopDefaults(
      JSON.stringify({
        id: 'g2',
        method: 'git.generateCommitMessage',
        params: { worktree: 'id:repo-1::/w' }
      }),
      'git.generateCommitMessage',
      'env-1',
      'phone-1',
      {
        nativeChatDefault: () => false,
        sourceControlAiSettings: () => ({
          sourceControlAi: { ...getDefaultSourceControlAiSettings(), agentId: 'claude' }
        }),
        phoneConnectionMode: () => 'automatic'
      }
    )

    await expect(
      verifyRelayedAntigravityGeneration({
        method: 'git.generateCommitMessage',
        frame: stamped,
        socket: createMockSocket(replies, [ANTIGRAVITY_CONFIGURED_MODEL_RUNTIME_CAPABILITY], sent, [
          { id: 'repo-1' }
        ]),
        replies,
        isCurrent: () => true,
        timeoutMs: 1_000
      })
    ).resolves.toBeUndefined()
    expect(sent.map((frame) => frame.method)).toEqual(['status.get', 'repo.list'])
  })

  it('still refuses malformed frames carrying resolved Antigravity params instead of failing open', async () => {
    const replies = new RelayedPhoneReplies(() => 1)
    const sent: Record<string, unknown>[] = []
    const malformed = JSON.stringify({
      id: 'g-malformed',
      method: 'git.generateCommitMessage',
      params: {
        worktree: 'id:repo-1::/w',
        sourceControlAiResolvedParams: { agentId: 'antigravity', model: 'gemini-3-pro' },
        sourceControlAi: 'not-an-object'
      }
    })

    await expect(
      verifyRelayedAntigravityGeneration({
        method: 'git.generateCommitMessage',
        frame: malformed,
        socket: createMockSocket(replies, [ANTIGRAVITY_CONFIGURED_MODEL_RUNTIME_CAPABILITY], sent),
        replies,
        isCurrent: () => true,
        timeoutMs: 1_000
      })
    ).rejects.toThrow(ANTIGRAVITY_HEADLESS_GENERATION_UPDATE_REQUIRED_MESSAGE)
    expect(sent.map((frame) => frame.method)).toEqual(['status.get'])
  })

  it('skips capability probes when resolved params explicitly pick another agent', () => {
    const replies = new RelayedPhoneReplies(() => 1)
    const sent: Record<string, unknown>[] = []
    const frame = JSON.stringify({
      id: 'g-claude-resolved',
      method: 'git.generateCommitMessage',
      params: {
        worktree: 'id:repo-1::/w',
        sourceControlAiResolvedParams: { agentId: 'claude', model: 'claude-sonnet-4-5' }
      }
    })

    expect(
      verifyRelayedAntigravityGeneration({
        method: 'git.generateCommitMessage',
        frame,
        socket: createMockSocket(replies, [], sent),
        replies,
        isCurrent: () => true,
        timeoutMs: 1_000
      })
    ).toBeUndefined()
    expect(sent).toEqual([])
  })
})

describe('MobileDesktopRelay Antigravity generation gating', () => {
  const tempDirs: string[] = []

  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  function createRelay(
    hostCapabilities: readonly string[],
    desktopSourceControlAi: ReturnType<typeof getDefaultSourceControlAiSettings>,
    hostRepos: readonly MockHostRepo[] = [],
    createSocket?: (args: {
      replies: RelayedPhoneReplies
      phone: RelayedPhone
      sentToHost: Record<string, unknown>[]
    }) => RemoteRuntimePassthroughSocket
  ) {
    const dir = mkdtempSync(join(tmpdir(), 'orca-relay-antigravity-'))
    tempDirs.push(dir)
    const sentToHost: Record<string, unknown>[] = []
    const phoneReplies: Record<string, unknown>[] = []
    const host: MobileDesktopRelayHost = {
      environmentId: 'env-1',
      fence: '1\0rt-1',
      pairing: {
        v: 2,
        endpoint: 'ws://127.0.0.1:1',
        deviceToken: 'd'.repeat(48),
        publicKeyB64: 'pk',
        scope: 'runtime'
      }
    }
    mocks.openSocket.mockImplementation(async (link) => ({
      socket: createSocket
        ? createSocket({ replies: link.replies, phone: link.phone, sentToHost })
        : createMockSocket(link.replies, hostCapabilities, sentToHost, hostRepos),
      hostToken: HOST_TOKEN,
      host
    }))
    const hosts: MobileDesktopRelayHosts = {
      list: () => ({
        environments: [],
        statusByEnvironmentId: new Map(),
        sshTargetLabels: new Map(),
        sshConnectionStates: new Map()
      }),
      resolve: async () => host,
      call: async (_host, method) =>
        method === 'status.get'
          ? {
              id: 'status',
              ok: true,
              result: {
                capabilities: [DELEGATED_MOBILE_DEVICES_RUNTIME_CAPABILITY, ...hostCapabilities]
              },
              _meta: { runtimeId: 'rt-1' }
            }
          : {
              id: 'sync',
              ok: true,
              result: {
                devices: [{ phoneKey: 'phone-1', token: HOST_TOKEN, deviceId: 'delegated-1' }]
              },
              _meta: { runtimeId: 'rt-1' }
            },
      hostsBrowserPage: () => false,
      onEnvironmentRetired: () => () => {},
      onStatusChanged: () => () => {},
      watchChanges: () => ({ close: () => {}, current: () => true })
    }
    const relay = new MobileDesktopRelay({
      hosts,
      listPhones: () => [{ phoneKey: 'phone-1', name: 'Phone' }],
      relayedPhoneServers: new RelayedPhoneServers(dir),
      allocateStreamId: () => 1,
      nativeChatDefault: () => false,
      sourceControlAiSettings: () => ({ sourceControlAi: desktopSourceControlAi }),
      phoneConnectionMode: () => 'automatic'
    })
    const phone: RelayedPhone = {
      connectionId: 'conn-1',
      deviceId: 'phone-1',
      deviceToken: PHONE_TOKEN,
      clientCapabilities: () => [],
      reply: (frame) => phoneReplies.push(ReplyFrameSchema.parse(JSON.parse(frame))),
      sendBinary: () => true
    }
    return { relay, phone, sentToHost, phoneReplies }
  }

  it('refuses relayed commit and PR generation on v1.4.286 hosts without forwarding them', async () => {
    const { relay, phone, sentToHost, phoneReplies } = createRelay(
      [ANTIGRAVITY_CONFIGURED_MODEL_RUNTIME_CAPABILITY],
      {
        ...getDefaultSourceControlAiSettings(),
        agentId: 'antigravity',
        selectedModelByAgent: { antigravity: 'gemini-3-pro' }
      }
    )

    const commitFrame = JSON.stringify({
      id: 'req-commit',
      deviceToken: PHONE_TOKEN,
      executionHost: 'runtime:env-1',
      method: 'git.generateCommitMessage',
      params: { worktree: 'id:repo-1::/w' }
    })
    await relay.forward(
      phone,
      'env-1',
      { id: 'req-commit', method: 'git.generateCommitMessage' },
      commitFrame
    )
    await vi.waitFor(() => expect(phoneReplies).toHaveLength(1))

    expect(phoneReplies[0]).toMatchObject({
      id: 'req-commit',
      ok: false,
      error: {
        code: 'remote_runtime_unavailable',
        message: ANTIGRAVITY_HEADLESS_GENERATION_UPDATE_REQUIRED_MESSAGE
      }
    })
    expect(sentToHost.map((frame) => frame.method)).toEqual(['status.get', 'repo.list'])

    const prFrame = JSON.stringify({
      id: 'req-pr',
      deviceToken: PHONE_TOKEN,
      executionHost: 'runtime:env-1',
      method: 'git.generatePullRequestFields',
      params: { worktree: 'id:repo-1::/w', base: 'main', title: '', body: '', draft: false }
    })
    await relay.forward(
      phone,
      'env-1',
      { id: 'req-pr', method: 'git.generatePullRequestFields' },
      prFrame
    )
    await vi.waitFor(() => expect(phoneReplies).toHaveLength(2))

    expect(phoneReplies[1]).toMatchObject({
      id: 'req-pr',
      ok: false,
      error: {
        code: 'remote_runtime_unavailable',
        message: ANTIGRAVITY_HEADLESS_GENERATION_UPDATE_REQUIRED_MESSAGE
      }
    })
    expect(sentToHost.map((frame) => frame.method)).toEqual([
      'status.get',
      'repo.list',
      'repo.list'
    ])
    relay.dispose()
  })

  it('refuses phone-supplied explicit Antigravity override even when desktop uses Claude', async () => {
    const { relay, phone, sentToHost, phoneReplies } = createRelay(
      [ANTIGRAVITY_CONFIGURED_MODEL_RUNTIME_CAPABILITY],
      { ...getDefaultSourceControlAiSettings(), agentId: 'claude' }
    )

    const frame = JSON.stringify({
      id: 'req-override',
      deviceToken: PHONE_TOKEN,
      executionHost: 'runtime:env-1',
      method: 'git.generateCommitMessage',
      params: {
        worktree: 'id:repo-1::/w',
        sourceControlAiResolvedParams: { agentId: 'antigravity', model: 'gemini-3-pro' }
      }
    })
    await relay.forward(
      phone,
      'env-1',
      { id: 'req-override', method: 'git.generateCommitMessage' },
      frame
    )
    await vi.waitFor(() => expect(phoneReplies).toHaveLength(1))

    expect(phoneReplies[0]).toMatchObject({
      id: 'req-override',
      ok: false,
      error: {
        code: 'remote_runtime_unavailable',
        message: ANTIGRAVITY_HEADLESS_GENERATION_UPDATE_REQUIRED_MESSAGE
      }
    })
    expect(sentToHost.map((entry) => entry.method)).toEqual(['status.get'])
    relay.dispose()
  })

  it('forwards relayed Antigravity generation once the host advertises git.antigravity-headless-generation.v1', async () => {
    const { relay, phone, sentToHost, phoneReplies } = createRelay(
      [ANTIGRAVITY_HEADLESS_GENERATION_RUNTIME_CAPABILITY],
      { ...getDefaultSourceControlAiSettings(), agentId: 'antigravity' }
    )

    const frame = JSON.stringify({
      id: 'req-ok',
      deviceToken: PHONE_TOKEN,
      executionHost: 'runtime:env-1',
      method: 'git.generateCommitMessage',
      params: { worktree: 'id:repo-1::/w' }
    })
    await relay.forward(
      phone,
      'env-1',
      { id: 'req-ok', method: 'git.generateCommitMessage' },
      frame
    )
    await vi.waitFor(() =>
      expect(sentToHost.map((entry) => entry.method)).toEqual([
        'status.get',
        'git.generateCommitMessage'
      ])
    )
    // The internal status.get reply is swallowed and never leaks to the phone.
    expect(phoneReplies).toEqual([])
    relay.dispose()
  })

  it('allows valid per-repo Claude override on a legacy host when desktop global default is Antigravity (STA-21521)', async () => {
    const { relay, phone, sentToHost, phoneReplies } = createRelay(
      [ANTIGRAVITY_CONFIGURED_MODEL_RUNTIME_CAPABILITY],
      {
        ...getDefaultSourceControlAiSettings(),
        agentId: 'antigravity',
        selectedModelByAgent: { antigravity: 'gemini-3-pro' }
      },
      [
        {
          id: 'repo-1',
          sourceControlAi: {
            actionOverrides: {
              commitMessage: { agentId: 'claude' }
            }
          }
        }
      ]
    )

    const frame = JSON.stringify({
      id: 'req-repo-claude',
      deviceToken: PHONE_TOKEN,
      executionHost: 'runtime:env-1',
      method: 'git.generateCommitMessage',
      params: { worktree: 'id:repo-1::/w' }
    })
    await relay.forward(
      phone,
      'env-1',
      { id: 'req-repo-claude', method: 'git.generateCommitMessage' },
      frame
    )
    await vi.waitFor(() =>
      expect(sentToHost.map((entry) => entry.method)).toContain('git.generateCommitMessage')
    )
    expect(phoneReplies).toEqual([])
    relay.dispose()
  })

  it('aborts pending preflight and never forwards generation when a mobile cancel arrives first (STA-21522)', async () => {
    let releaseStatus: (() => void) | null = null
    const { relay, phone, sentToHost, phoneReplies } = createRelay(
      [ANTIGRAVITY_HEADLESS_GENERATION_RUNTIME_CAPABILITY],
      { ...getDefaultSourceControlAiSettings(), agentId: 'antigravity' },
      [],
      ({ replies, phone: linkPhone, sentToHost: sent }) => ({
        send: (frame: string) => {
          const parsed = SentFrameSchema.parse(JSON.parse(frame))
          sent.push(parsed)
          if (parsed.method === 'status.get') {
            releaseStatus = () => {
              replies.text(
                JSON.stringify({
                  id: parsed.id,
                  ok: true,
                  result: { capabilities: [ANTIGRAVITY_HEADLESS_GENERATION_RUNTIME_CAPABILITY] }
                })
              )
            }
          } else if (parsed.method === 'git.cancelGenerateCommitMessage') {
            queueMicrotask(() => {
              const reply = replies.text(
                JSON.stringify({ id: parsed.id, ok: true, result: { ok: true } })
              )
              if (reply) {
                linkPhone.reply(reply)
              }
            })
          }
          return true
        },
        close: () => {}
      })
    )

    await relay.forward(
      phone,
      'env-1',
      { id: 'req-gen', method: 'git.generateCommitMessage' },
      JSON.stringify({
        id: 'req-gen',
        deviceToken: PHONE_TOKEN,
        executionHost: 'runtime:env-1',
        method: 'git.generateCommitMessage',
        params: { worktree: 'id:repo-1::/w' }
      })
    )
    await vi.waitFor(() => expect(releaseStatus).not.toBeNull())

    await relay.forward(
      phone,
      'env-1',
      { id: 'req-cancel', method: 'git.cancelGenerateCommitMessage' },
      JSON.stringify({
        id: 'req-cancel',
        deviceToken: PHONE_TOKEN,
        executionHost: 'runtime:env-1',
        method: 'git.cancelGenerateCommitMessage',
        params: { worktree: 'id:repo-1::/w' }
      })
    )

    await vi.waitFor(() =>
      expect(phoneReplies.find((entry) => entry.id === 'req-gen')).toMatchObject({
        id: 'req-gen',
        ok: true,
        result: { success: false, canceled: true }
      })
    )

    // Release the pending status.get after cancel landed, then send a second request to flush continuations.
    releaseStatus!()
    await relay.forward(
      phone,
      'env-1',
      { id: 'req-next', method: 'git.generateCommitMessage' },
      JSON.stringify({
        id: 'req-next',
        deviceToken: PHONE_TOKEN,
        executionHost: 'runtime:env-1',
        method: 'git.generateCommitMessage',
        params: { worktree: 'id:repo-2::/w2' }
      })
    )
    await vi.waitFor(() => expect(sentToHost.some((entry) => entry.id === 'req-next')).toBe(true))

    expect(sentToHost.some((entry) => entry.id === 'req-gen')).toBe(false)
    relay.dispose()
  })

  it('caches status.get per relay connection and resets on reconnect (STA-21523)', async () => {
    const { relay, phone, sentToHost } = createRelay(
      [ANTIGRAVITY_HEADLESS_GENERATION_RUNTIME_CAPABILITY],
      { ...getDefaultSourceControlAiSettings(), agentId: 'antigravity' }
    )

    const genFrame = (id: string) =>
      JSON.stringify({
        id,
        deviceToken: PHONE_TOKEN,
        executionHost: 'runtime:env-1',
        method: 'git.generateCommitMessage',
        params: { worktree: 'id:repo-1::/w' }
      })

    await relay.forward(
      phone,
      'env-1',
      { id: 'req-1', method: 'git.generateCommitMessage' },
      genFrame('req-1')
    )
    await vi.waitFor(() =>
      expect(
        sentToHost.filter((entry) => entry.method === 'git.generateCommitMessage')
      ).toHaveLength(1)
    )

    await relay.forward(
      phone,
      'env-1',
      { id: 'req-2', method: 'git.generateCommitMessage' },
      genFrame('req-2')
    )
    await vi.waitFor(() =>
      expect(
        sentToHost.filter((entry) => entry.method === 'git.generateCommitMessage')
      ).toHaveLength(2)
    )
    // Second generation on the same connection must make 0 additional status.get RPCs.
    expect(sentToHost.filter((entry) => entry.method === 'status.get')).toHaveLength(1)

    // Closing the connection resets the per-connection capability cache.
    relay.closePhoneConnection(phone.connectionId)
    await relay.forward(
      phone,
      'env-1',
      { id: 'req-3', method: 'git.generateCommitMessage' },
      genFrame('req-3')
    )
    await vi.waitFor(() =>
      expect(
        sentToHost.filter((entry) => entry.method === 'git.generateCommitMessage')
      ).toHaveLength(3)
    )
    expect(sentToHost.filter((entry) => entry.method === 'status.get')).toHaveLength(2)
    relay.dispose()
  })

  it('runs worktree.show and repo.list concurrently on legacy hosts with a bounded preflight timeout (STA-21523)', async () => {
    const replies = new RelayedPhoneReplies(() => 1)
    const sent: Record<string, unknown>[] = []
    let releaseWorktreeShow: (() => void) | null = null
    let releaseRepoList: (() => void) | null = null

    const socket: RemoteRuntimePassthroughSocket = {
      send: (frame: string) => {
        const parsed = SentFrameSchema.parse(JSON.parse(frame))
        sent.push(parsed)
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
          releaseWorktreeShow = () => {
            replies.text(
              JSON.stringify({
                id: parsed.id,
                ok: true,
                result: { worktree: { id: 'repo-1::/w', repoId: 'repo-1' } }
              })
            )
          }
        } else if (parsed.method === 'repo.list') {
          releaseRepoList = () => {
            replies.text(
              JSON.stringify({
                id: parsed.id,
                ok: true,
                result: {
                  repos: [
                    {
                      id: 'repo-1',
                      sourceControlAi: {
                        actionOverrides: { commitMessage: { agentId: 'claude' } }
                      }
                    }
                  ]
                }
              })
            )
          }
        }
        return true
      },
      close: () => {}
    }

    const stamped = withRelayedDesktopDefaults(
      JSON.stringify({
        id: 'g-parallel',
        method: 'git.generateCommitMessage',
        params: { worktree: '/w' }
      }),
      'git.generateCommitMessage',
      'env-1',
      'phone-1',
      {
        nativeChatDefault: () => false,
        sourceControlAiSettings: () => ({
          sourceControlAi: { ...getDefaultSourceControlAiSettings(), agentId: 'antigravity' }
        }),
        phoneConnectionMode: () => 'automatic'
      }
    )

    const pending = verifyRelayedAntigravityGeneration({
      method: 'git.generateCommitMessage',
      frame: stamped,
      socket,
      replies,
      isCurrent: () => true,
      timeoutMs: 15_000
    })

    // Both worktree.show and repo.list must be in flight concurrently before either replies.
    await vi.waitFor(() => {
      expect(releaseWorktreeShow).not.toBeNull()
      expect(releaseRepoList).not.toBeNull()
    })
    releaseWorktreeShow!()
    releaseRepoList!()
    await expect(pending).resolves.toBeUndefined()
  })

  it('caps total preflight duration to RELAY_ANTIGRAVITY_PREFLIGHT_TIMEOUT_MS across serial status + parallel repo lookup (STA-21523)', async () => {
    vi.useFakeTimers()
    try {
      const replies = new RelayedPhoneReplies(() => 1)
      let releaseStatus: (() => void) | null = null
      const socket: RemoteRuntimePassthroughSocket = {
        send: (frame: string) => {
          const parsed = SentFrameSchema.parse(JSON.parse(frame))
          if (parsed.method === 'status.get') {
            releaseStatus = () => {
              replies.text(
                JSON.stringify({
                  id: parsed.id,
                  ok: true,
                  result: { capabilities: [ANTIGRAVITY_CONFIGURED_MODEL_RUNTIME_CAPABILITY] }
                })
              )
            }
          }
          return true
        },
        close: () => {}
      }

      const stamped = withRelayedDesktopDefaults(
        JSON.stringify({
          id: 'g-budget',
          method: 'git.generateCommitMessage',
          params: { worktree: '/w' }
        }),
        'git.generateCommitMessage',
        'env-1',
        'phone-1',
        {
          nativeChatDefault: () => false,
          sourceControlAiSettings: () => ({
            sourceControlAi: { ...getDefaultSourceControlAiSettings(), agentId: 'claude' }
          }),
          phoneConnectionMode: () => 'automatic'
        }
      )

      const pending = verifyRelayedAntigravityGeneration({
        method: 'git.generateCommitMessage',
        frame: stamped,
        socket,
        replies,
        isCurrent: () => true,
        timeoutMs: 15_000
      })
      const rejection = expect(pending).rejects.toThrow(
        'Timed out confirming the executing Orca server.'
      )

      // Spend 3s on status.get, then leave repo.list + worktree.show unanswered: remaining budget is only 2s (5s total).
      await vi.advanceTimersByTimeAsync(3_000)
      releaseStatus!()
      await vi.advanceTimersByTimeAsync(RELAY_ANTIGRAVITY_PREFLIGHT_TIMEOUT_MS - 3_000)
      await rejection
    } finally {
      vi.useRealTimers()
    }
  })
})

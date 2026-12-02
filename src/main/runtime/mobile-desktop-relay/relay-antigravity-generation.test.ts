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
import { verifyRelayedAntigravityGeneration } from './relay-antigravity-generation'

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
    expect(sent.map((frame) => frame.method)).toEqual(['status.get'])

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
    hostRepos: readonly MockHostRepo[] = []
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
      socket: createMockSocket(link.replies, hostCapabilities, sentToHost, hostRepos),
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
    expect(sentToHost.map((frame) => frame.method)).toEqual(['status.get'])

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
    expect(sentToHost.map((frame) => frame.method)).toEqual(['status.get', 'status.get'])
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
})

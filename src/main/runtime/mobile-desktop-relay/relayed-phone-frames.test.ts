import { nativeChatPreferenceFor } from '../../../shared/agent-launch/choices/structured-native-chat-launch-route'
import {
  readAgentLaunchModeSettings,
  decideAgentLaunchMode
} from '../../agent-launch/agent-launch-mode'
import { describe, expect, it, vi } from 'vitest'
import {
  encodeTerminalStreamFrame,
  decodeTerminalStreamFrame,
  TerminalStreamOpcode
} from '../../../shared/terminal/stream/terminal-stream-protocol'
import {
  BrowserScreencastOpcode,
  encodeBrowserScreencastFrame
} from '../../../shared/browser/screencast/browser-screencast-protocol'
import { COMPRESSED_FRAMES_CLIENT_CAPABILITY } from '../../../shared/remote-runtime/e2ee/paired-e2ee-compressed-frame'
import {
  BROWSER_AUDIO_MUTE_RUNTIME_CAPABILITY,
  BROWSER_CERTIFICATE_TRUST_RUNTIME_CAPABILITY,
  BROWSER_CLIENT_HOST_RUNTIME_CAPABILITY,
  BROWSER_DROP_FILES_RUNTIME_CAPABILITY,
  BROWSER_FIND_IN_PAGE_RUNTIME_CAPABILITY,
  BROWSER_GRAB_NAVIGATE_RUNTIME_CAPABILITY,
  BROWSER_GRAB_RUNTIME_CAPABILITY,
  BROWSER_MOBILE_STOP_RUNTIME_CAPABILITY,
  BROWSER_PAGE_PROMPTS_RUNTIME_CAPABILITY,
  BROWSER_PAGE_ZOOM_RUNTIME_CAPABILITY,
  BROWSER_SCREENCAST_RUNTIME_CAPABILITY,
  BROWSER_SITE_DISPLAY_RUNTIME_CAPABILITY,
  BROWSER_SITE_FIT_WIDTH_RUNTIME_CAPABILITY,
  BROWSER_STOP_HARD_RELOAD_RUNTIME_CAPABILITY
} from '../../../shared/browser/runtime/browser-runtime-capabilities'
import { AGENT_CLI_UPDATE_FINISH_EVENT_CLIENT_CAPABILITY } from '../../../shared/agent-launch/installation/agent-cli-update'
import { RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY } from '../../../shared/remote-runtime/rpc/runtime-rpc-staged-reply'
import {
  declareRelayedPhoneCapabilities,
  RelayedPhoneReplies,
  relayedPhoneCapabilities,
  rewriteRelayedPhoneRequest,
  withRelayedLaunchChatDefault,
  withRelayedSourceControlAiSettings
} from './relayed-phone-frames'
import { GitGenerateCommitMessage } from '../../../shared/rpc-contract/source-control/git-params'
import { getDefaultSourceControlAiSettings } from '../../../shared/source-control/ai/settings/source-control-ai-settings'

// Everything a call on a rendered page needs that names the page, so the machine serves it.
const RENDERED_PAGE_CONTROLS = [
  BROWSER_SCREENCAST_RUNTIME_CAPABILITY,
  BROWSER_CERTIFICATE_TRUST_RUNTIME_CAPABILITY,
  BROWSER_PAGE_ZOOM_RUNTIME_CAPABILITY,
  BROWSER_SITE_DISPLAY_RUNTIME_CAPABILITY,
  BROWSER_SITE_FIT_WIDTH_RUNTIME_CAPABILITY,
  BROWSER_STOP_HARD_RELOAD_RUNTIME_CAPABILITY,
  BROWSER_FIND_IN_PAGE_RUNTIME_CAPABILITY,
  BROWSER_MOBILE_STOP_RUNTIME_CAPABILITY,
  BROWSER_GRAB_RUNTIME_CAPABILITY,
  BROWSER_GRAB_NAVIGATE_RUNTIME_CAPABILITY,
  BROWSER_AUDIO_MUTE_RUNTIME_CAPABILITY
]
const DESKTOP_TOKEN = 'a'.repeat(48)
const HOST_TOKEN = 'b'.repeat(48)

describe('rewriteRelayedPhoneRequest', () => {
  it('swaps the desktop token everywhere and strips the envelope routing fields', () => {
    const frame = JSON.stringify({
      id: 'r1',
      deviceToken: DESKTOP_TOKEN,
      executionHost: 'runtime:env-1',
      method: 'terminal.unsubscribe',
      params: {
        subscriptionId: `terminal-1:${DESKTOP_TOKEN}`,
        client: { id: DESKTOP_TOKEN, type: 'mobile' },
        nested: [{ mobileClient: { id: DESKTOP_TOKEN } }]
      }
    })
    const rewritten = rewriteRelayedPhoneRequest(frame, DESKTOP_TOKEN, HOST_TOKEN)
    expect(frame).toContain(DESKTOP_TOKEN)
    expect(rewritten).not.toContain(DESKTOP_TOKEN)
    expect(JSON.parse(rewritten)).toEqual({
      id: 'r1',
      method: 'terminal.unsubscribe',
      params: {
        subscriptionId: `terminal-1:${HOST_TOKEN}`,
        client: { id: HOST_TOKEN, type: 'mobile' },
        nested: [{ mobileClient: { id: HOST_TOKEN } }]
      }
    })
  })
})

describe('relayed phone capabilities', () => {
  // The relaying passthrough socket inflates compressed frames before rewriting, so server->desktop stays compressed.
  it('offers a paired server compressed frames alongside browser client host capability', () => {
    const phone = ['agent-session.turn-item.v1', COMPRESSED_FRAMES_CLIENT_CAPABILITY]
    const update = JSON.stringify({
      id: 'r1',
      method: 'runtime.clientCapabilities.update',
      params: { clientCapabilities: phone }
    })

    expect(relayedPhoneCapabilities(phone)).toEqual([
      'agent-session.turn-item.v1',
      COMPRESSED_FRAMES_CLIENT_CAPABILITY,
      BROWSER_CLIENT_HOST_RUNTIME_CAPABILITY
    ])
    expect(JSON.parse(declareRelayedPhoneCapabilities(update)).params.clientCapabilities).toEqual(
      relayedPhoneCapabilities(phone)
    )
  })

  it('strips rpc.staged-reply.v1 because MobileDesktopRelay does not forward rpc.readStagedReply', () => {
    const phone = [
      'agent-session.turn-item.v1',
      RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY,
      COMPRESSED_FRAMES_CLIENT_CAPABILITY
    ]
    const update = JSON.stringify({
      id: 'r2',
      method: 'runtime.clientCapabilities.update',
      params: { clientCapabilities: phone }
    })

    expect(relayedPhoneCapabilities(phone)).not.toContain(
      RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY
    )
    expect(
      JSON.parse(declareRelayedPhoneCapabilities(update)).params.clientCapabilities
    ).not.toContain(RUNTIME_RPC_STAGED_REPLY_CLIENT_CAPABILITY)
  })

  it('strips transport.paced-frames.v1 because the passthrough socket does not join parts', () => {
    expect(relayedPhoneCapabilities(['transport.paced-frames.v1'])).not.toContain(
      'transport.paced-frames.v1'
    )
  })

  it('strips agent-cli-update.finish-event.v1 because runtime.clientEvents.subscribe is desktop-local', () => {
    const phone = [
      'agent-session.turn-item.v1',
      AGENT_CLI_UPDATE_FINISH_EVENT_CLIENT_CAPABILITY,
      COMPRESSED_FRAMES_CLIENT_CAPABILITY
    ]
    const update = JSON.stringify({
      id: 'r3',
      method: 'runtime.clientCapabilities.update',
      params: { clientCapabilities: phone }
    })

    expect(relayedPhoneCapabilities(phone)).not.toContain(
      AGENT_CLI_UPDATE_FINISH_EVENT_CLIENT_CAPABILITY
    )
    expect(
      JSON.parse(declareRelayedPhoneCapabilities(update)).params.clientCapabilities
    ).not.toContain(AGENT_CLI_UPDATE_FINISH_EVENT_CLIENT_CAPABILITY)
  })
})

describe('RelayedPhoneReplies', () => {
  function replies(firstDesktopId = 100) {
    let next = firstDesktopId
    return new RelayedPhoneReplies(() => next++)
  }
  const subscribed = (id: string, streamId: number) =>
    JSON.stringify({
      id,
      ok: true,
      streaming: true,
      result: { type: 'subscribed', streamId },
      _meta: { runtimeId: 'host' }
    })
  const output = (streamId: number) =>
    encodeTerminalStreamFrame({
      opcode: TerminalStreamOpcode.Output,
      streamId,
      seq: 7,
      payload: new TextEncoder().encode('hi')
    })

  it('renumbers host stream ids in results and terminal frame headers into the desktop space', () => {
    const relay = replies()
    relay.noteForwarded('s1')
    relay.noteForwarded('s2')
    // Independent hosts allocate overlapping ids; the phone must see distinct ones.
    expect(JSON.parse(relay.text(subscribed('s1', 1))!.frame).result.streamId).toBe(100)
    expect(JSON.parse(relay.text(subscribed('s2', 2))!.frame).result.streamId).toBe(101)
    const frame = decodeTerminalStreamFrame(relay.binary(output(2))!)
    expect(frame).toMatchObject({ streamId: 101, seq: 7, opcode: TerminalStreamOpcode.Output })
    expect(new TextDecoder().decode(frame!.payload)).toBe('hi')
  })

  it('drops terminal frames for streams the phone was never told of and passes other binary untouched', () => {
    const relay = replies()
    expect(relay.binary(output(9))).toBeNull()
    const screencast = encodeBrowserScreencastFrame({
      opcode: BrowserScreencastOpcode.Frame,
      seq: 1,
      format: 'jpeg',
      metadata: { deviceWidth: 1 },
      image: new Uint8Array([1, 2, 3])
    })
    expect(relay.binary(screencast)).toBe(screencast)
  })

  // An orcad WSL host has no window or offscreen pages, so its status never offers page controls;
  // the desktop that renders its pages serves them (mute, zoom, find, site display), so it says so.
  it("offers the page controls this desktop serves on a WSL host's status, only while it renders its pages", () => {
    const hostStatus = (id: string) =>
      JSON.stringify({ id, ok: true, result: { capabilities: ['host.own'] }, _meta: {} })
    const capabilitiesOf = (reply: { frame: string } | null): string[] => {
      const capabilities: unknown = reply ? JSON.parse(reply.frame).result.capabilities : null
      return Array.isArray(capabilities) ? capabilities.map(String).sort() : []
    }
    const relay = replies()
    relay.noteForwarded('rendered', { method: 'status.get', browserScreencast: () => true })
    relay.noteForwarded('elsewhere', { method: 'status.get', browserScreencast: () => false })
    const rendered = capabilitiesOf(relay.text(hostStatus('rendered')))
    expect(rendered).toEqual(['host.own', ...RENDERED_PAGE_CONTROLS].sort())
    // A prompt answer names no page (so it reaches the host), and dropped files land as Linux paths.
    expect(rendered).not.toContain(BROWSER_PAGE_PROMPTS_RUNTIME_CAPABILITY)
    expect(rendered).not.toContain(BROWSER_DROP_FILES_RUNTIME_CAPABILITY)
    expect(capabilitiesOf(relay.text(hostStatus('elsewhere')))).toEqual(['host.own'])
  })

  it('passes non-stream replies through byte for byte and forgets a stream once it ends', () => {
    const relay = replies()
    relay.noteForwarded('s1', { method: 'terminal.subscribe' })
    relay.noteForwarded('q', { method: 'status.get' })
    const plain = '{"id":"q","ok":true,"result":{"x":1},"_meta":{"runtimeId":"h"}}'
    expect(relay.text(plain)).toEqual({ frame: plain, method: 'status.get' })
    expect(relay.text('{"_keepalive":true}')).toEqual({ frame: '{"_keepalive":true}' })
    const subscribedReply = relay.text(subscribed('s1', 1))
    // Streaming events omit method so they stay on the normal outbound lane.
    expect(subscribedReply?.method).toBeUndefined()
    const endReply = relay.text(
      JSON.stringify({ id: 's1', ok: true, streaming: true, result: { type: 'end' }, _meta: {} })
    )
    expect(endReply?.method).toBeUndefined()
    expect(relay.binary(output(1))).toBeNull()
    expect(relay.takeOpenRequestIds()).toEqual([])
  })

  it('reports unfinished requests, and swallows replies to requests the relay sent itself', () => {
    const relay = replies()
    relay.noteForwarded('open')
    relay.noteForwarded('mine', { swallowReplies: true })
    expect(relay.text('{"id":"mine","ok":true,"result":{},"_meta":{"runtimeId":"h"}}')).toBeNull()
    relay.noteForwarded('mine-2', { swallowReplies: true })
    expect(relay.takeOpenRequestIds()).toEqual(['open'])
  })

  it('bounds swallow tombstones with a FIFO cap when a host silently drops internal replies (STA-21589)', async () => {
    const relay = replies()
    const total = 300
    for (let i = 0; i < total; i += 1) {
      const controller = new AbortController()
      const pending = relay.request(`probe-${i}`, () => true, 10_000, controller.signal)
      controller.abort()
      await expect(pending).rejects.toThrow('The relayed request was cancelled.')
    }
    const oldestReply = '{"id":"probe-0","ok":true,"result":{}}'
    const newestReply = `{"id":"probe-${total - 1}","ok":true,"result":{}}`
    // Oldest tombstones beyond the 256 FIFO cap must be evicted; newest tombstones stay swallowed.
    expect(relay.text(oldestReply)).toEqual({ frame: oldestReply })
    expect(relay.text(newestReply)).toBeNull()
  })

  it('expires swallow tombstones after 60s TTL without keeping background timers (STA-21589)', async () => {
    vi.useFakeTimers()
    try {
      const relay = replies()
      const first = relay.request('probe-ttl-1', () => true, 1_000)
      const second = relay.request('probe-ttl-2', () => true, 1_000)
      const firstRejection = expect(first).rejects.toThrow(
        'Timed out confirming the executing Orca server.'
      )
      const secondRejection = expect(second).rejects.toThrow(
        'Timed out confirming the executing Orca server.'
      )
      await vi.advanceTimersByTimeAsync(1_000)
      await firstRejection
      await secondRejection

      // Zero timers should remain once the requests have settled into tombstones.
      expect(vi.getTimerCount()).toBe(0)

      // Within the 60s TTL, late replies are still swallowed.
      await vi.advanceTimersByTimeAsync(59_000)
      expect(relay.text('{"id":"probe-ttl-1","ok":true,"result":{}}')).toBeNull()

      // Past the 60s TTL, tombstones expire cleanly without timers.
      await vi.advanceTimersByTimeAsync(2_000)
      const lateExpired = '{"id":"probe-ttl-2","ok":true,"result":{}}'
      expect(relay.text(lateExpired)).toEqual({ frame: lateExpired })
    } finally {
      vi.useRealTimers()
    }
  })
})

it.each(['chat', 'terminal'] as const)(
  'stamps resolved %s desktop defaults and exceptions independently of host settings',
  (agentDefaultSurface) => {
    const desktop = {
      agentDefaultSurface,
      nativeChatProviders: { codex: agentDefaultSurface !== 'chat' }
    }
    for (const agent of ['claude', 'codex']) {
      const frame = JSON.stringify({
        id: agent,
        method: 'agent.launch',
        params: { agent }
      })
      const stamped = JSON.parse(
        withRelayedLaunchChatDefault(frame, 'agent.launch', (id) =>
          nativeChatPreferenceFor(desktop, id)
        )
      )
      const settings = readAgentLaunchModeSettings(
        {
          requireStore: () => ({
            getSettings: () => ({
              agentDefaultSurface: agentDefaultSurface === 'chat' ? 'terminal' : 'chat'
            })
          })
        },
        stamped.params
      )
      const chat = nativeChatPreferenceFor(desktop, agent)
      expect(stamped.params.nativeChatDefault).toBe(chat)
      expect(decideAgentLaunchMode({ placement: { agent }, settings }).mode).toBe(
        chat ? 'structured' : 'terminal'
      )
      expect(
        decideAgentLaunchMode({
          placement: { agent },
          settings,
          surface: chat ? 'terminal' : 'chat'
        }).mode
      ).toBe(chat ? 'terminal' : 'structured')
    }
  }
)

it("keeps the phone's own Chat or CLI pick over the desktop default", () => {
  const frame = JSON.stringify({
    id: 'pi',
    method: 'agent.launchReplay',
    params: { agent: 'pi', nativeChatDefault: true }
  })
  const stamped = JSON.parse(withRelayedLaunchChatDefault(frame, 'agent.launchReplay', () => false))
  expect(stamped.params.nativeChatDefault).toBe(true)
})

describe('withRelayedSourceControlAiSettings', () => {
  const sourceControlAi = { ...getDefaultSourceControlAiSettings(), agentId: 'codex' as const }
  const desktop = () => ({
    sourceControlAi,
    agentCmdOverrides: { codex: '/opt/codex' },
    defaultTuiAgent: 'blank' as const
  })

  it("sends the desktop's AI settings and its key for this server with a relayed generation", () => {
    const frame = JSON.stringify({
      id: 'g1',
      method: 'git.generateCommitMessage',
      params: { worktree: 'id:w1' }
    })
    const params = JSON.parse(
      withRelayedSourceControlAiSettings(frame, 'git.generateCommitMessage', 'env-1', desktop)
    ).params
    expect(params).toEqual({
      worktree: 'id:w1',
      sourceControlAi,
      agentCmdOverrides: { codex: '/opt/codex' },
      defaultTuiAgent: null,
      commitMessageDiscoveryHostKey: 'runtime:env-1'
    })
    expect(GitGenerateCommitMessage.safeParse(params).success).toBe(true)
  })
})

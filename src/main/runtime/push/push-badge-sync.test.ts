import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MobilePushRegistration } from '../../../shared/notifications/mobile-push-contract'
import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { BotItemsStale } from '../../../shared/bot-types'
import type { RuntimeClientEvent } from '../../../shared/remote-runtime/session-graph/runtime-client-events'
import type { AgentPaneChange } from '../../agent-hooks/observations/agent-transition-detector'
import { PushBadgeSync } from './push-badge-sync'
import { mobilePushTokenDigest } from './push-token-digest'

afterEach(() => {
  vi.useRealTimers()
})

describe('PushBadgeSync', () => {
  it('suppresses live renewal resends only for iOS clients advertising clearBadgeOnOpen', async () => {
    vi.useFakeTimers()
    const later = Date.now() + 60_000
    const newIosInput = {
      deviceId: 'phone-tailscale',
      platform: 'ios',
      token: 'phone',
      filter: { badge: true, clearBadgeOnOpen: true }
    } as const
    const oldIosInput = {
      deviceId: 'phone-old',
      platform: 'ios',
      token: 'phone-old',
      filter: { badge: true }
    } as const
    const reg = (
      registrationId: string,
      input: typeof newIosInput | typeof oldIosInput,
      expiresAt: number
    ): MobilePushRegistration => ({
      registrationId,
      filter: { ...input.filter },
      expiresAt,
      tokenDigest: mobilePushTokenDigest(input)
    })
    let devices = [
      { deviceId: 'phone-lan', pushRegistration: reg('lan', newIosInput, later) },
      { deviceId: 'phone-tailscale', pushRegistration: reg('tailscale', newIosInput, later + 1) },
      { deviceId: 'phone-old', pushRegistration: reg('old-ios', oldIosInput, later) }
    ]
    const sent: string[][] = []
    const needsYouCounts = vi.fn(async (now: number) => ({
      counts: { 'bot-1': 3 },
      othersLast: {},
      at: now
    }))
    const sync = new PushBadgeSync({
      client: {
        send: async ({ registrationIds }) => {
          sent.push([...registrationIds])
          return {
            ok: true,
            results: registrationIds.map((registrationId) => ({
              registrationId,
              status: 'queued'
            }))
          }
        }
      },
      registry: { listDevices: () => devices, setPushRegistration: () => true },
      runtime: { botItems: { needsYouCounts } }
    })

    sync.start()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(sent).toEqual([['tailscale', 'old-ios']])
    expect(needsYouCounts).toHaveBeenCalledTimes(1)

    // New iOS client live lease renewal skips redundant recount & send.
    sync.noteRegistered('tailscale', newIosInput, reg('tailscale', newIosInput, later))
    await vi.advanceTimersByTimeAsync(1_000)
    expect(sent).toEqual([['tailscale', 'old-ios']])

    // Older iOS client without clearBadgeOnOpen still resends on renewal to repair missed offline pushes.
    sync.noteRegistered('old-ios', oldIosInput, reg('old-ios', oldIosInput, later))
    await vi.advanceTimersByTimeAsync(1_000)
    expect(sent).toEqual([['tailscale', 'old-ios'], ['old-ios']])

    // Removing newest row of the new phone falls back to its remaining row.
    devices = devices.filter((device) => device.deviceId !== 'phone-tailscale')
    sync.request()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(sent).toEqual([['tailscale', 'old-ios'], ['old-ios'], ['lan']])
    sync.stop()
  })

  it('tracks agent transitions incrementally without rescanning full snapshots, reuses item notices, and clears on final bot delete', async () => {
    vi.useFakeTimers()
    const later = Date.now() + 60_000
    let bots: { id: string; itemsStale?: BotItemsStale }[] = [{ id: 'bot-1' }]
    let botsEnabled = true
    let onBotsWritten: (() => void) | null = null
    let onClientEvent: ((event: RuntimeClientEvent) => void) | null = null
    let onTransition: ((change: AgentPaneChange) => void) | null = null
    const rowsByPane = new Map<string, AgentStatusIpcPayload[]>()
    for (let i = 0; i < 100; i++) {
      rowsByPane.set(`tab-${i}:leaf`, [
        {
          paneKey: `tab-${i}:leaf`,
          worktreeId: `wt-${i}`,
          state: 'working',
          prompt: '',
          connectionId: null,
          receivedAt: Date.now(),
          stateStartedAt: Date.now()
        }
      ])
    }
    const listBots = vi.fn(() => bots)
    const getAgentStatusSnapshotFn = vi.fn(() => [...rowsByPane.values()].flat())
    const needsYouCounts = vi.fn(async (now: number) => ({
      counts: { 'bot-1': 1 },
      othersLast: {},
      at: now
    }))
    const badges: number[] = []
    const sync = new PushBadgeSync({
      client: {
        send: async ({ registrationIds, notification }) => {
          badges.push(notification.badge ?? -1)
          return {
            ok: true,
            results: registrationIds.map((registrationId) => ({
              registrationId,
              status: 'queued'
            }))
          }
        }
      },
      registry: {
        listDevices: () => [
          {
            deviceId: 'iphone',
            pushRegistration: { registrationId: 'r1', filter: { badge: true }, expiresAt: later }
          }
        ],
        setPushRegistration: () => true
      },
      runtime: {
        getAgentStatusSnapshotFn,
        getAgentStatusRowsForPane: (paneKey) => rowsByPane.get(paneKey) ?? [],
        bots: { enabled: () => botsEnabled, list: listBots },
        onBotsWritten: (listener) => {
          onBotsWritten = listener
          return () => {}
        },
        botItems: { needsYouCounts },
        agentTransitions: {
          subscribeHostLists: (listener) => {
            onTransition = listener
            return () => {}
          }
        },
        onClientEvent: (listener) => {
          onClientEvent = listener
          return () => {}
        }
      }
    })

    sync.start()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(badges).toEqual([1])
    expect(getAgentStatusSnapshotFn).toHaveBeenCalledTimes(1)
    expect(needsYouCounts).toHaveBeenCalledTimes(1)

    // Ten needs-you transitions across 100 agents must never call getAgentStatusSnapshotFn again.
    for (let i = 0; i < 5; i++) {
      const paneKey = `tab-${i}:leaf`
      rowsByPane.set(paneKey, [
        {
          paneKey,
          worktreeId: `wt-${i}`,
          state: 'waiting',
          prompt: 'Approve?',
          connectionId: null,
          receivedAt: Date.now(),
          stateStartedAt: Date.now()
        }
      ])
      onTransition!({
        kind: 'moved',
        paneKey,
        workspace: { worktreeId: `wt-${i}`, sshHostId: null },
        from: 'working',
        to: 'needs-you',
        at: Date.now(),
        transition: 'needs-input'
      })
      await vi.advanceTimersByTimeAsync(1_000)

      rowsByPane.set(paneKey, [
        {
          paneKey,
          worktreeId: `wt-${i}`,
          state: 'working',
          prompt: '',
          connectionId: null,
          receivedAt: Date.now(),
          stateStartedAt: Date.now()
        }
      ])
      onTransition!({
        kind: 'moved',
        paneKey,
        workspace: { worktreeId: `wt-${i}`, sshHostId: null },
        from: 'needs-you',
        to: 'working',
        at: Date.now(),
        transition: null
      })
      await vi.advanceTimersByTimeAsync(1_000)
    }
    expect(getAgentStatusSnapshotFn).toHaveBeenCalledTimes(1)
    expect(needsYouCounts).toHaveBeenCalledTimes(1)
    expect(listBots).toHaveBeenCalledTimes(1)
    expect(badges).toEqual([1, 2, 1, 2, 1, 2, 1, 2, 1, 2, 1])

    // Item notice carries needsYou: reuses snapshot without re-querying or scanning the bot roster.
    onClientEvent!({
      type: 'botsChanged',
      kinds: ['items'],
      needsYou: { counts: { 'bot-1': 3 }, at: Date.now() }
    })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(badges.at(-1)).toBe(3)
    expect(needsYouCounts).toHaveBeenCalledTimes(1)
    expect(listBots).toHaveBeenCalledTimes(1)

    // Unrelated settings/status/theme notices skip roster reads entirely; unchanged bot writes do not recount.
    const sendsBeforeNoise = badges.length
    const listCallsBeforeSettings = listBots.mock.calls.length
    for (let i = 0; i < 5; i++) {
      onClientEvent!({ type: 'botsChanged', kinds: ['settings'] })
      onClientEvent!({ type: 'botsChanged', kinds: ['status'] })
      onClientEvent!({ type: 'settingsChanged', keys: ['theme'] })
    }
    expect(listBots).toHaveBeenCalledTimes(listCallsBeforeSettings)
    for (let i = 0; i < 5; i++) {
      onClientEvent!({ type: 'botsChanged', kinds: ['bot'] })
      onBotsWritten!()
      await vi.advanceTimersByTimeAsync(1_000)
    }
    expect(needsYouCounts).toHaveBeenCalledTimes(1)
    expect(badges).toHaveLength(sendsBeforeNoise)

    // Changing a bot's stale policy invalidates and recounts.
    bots = [{ id: 'bot-1', itemsStale: 7 }]
    onBotsWritten!()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(needsYouCounts).toHaveBeenCalledTimes(2)
    expect(badges.at(-1)).toBe(1)

    // Disabling bots via settingsChanged clears bot items without querying SQLite or scanning the roster.
    const listCallsBeforeDisable = listBots.mock.calls.length
    botsEnabled = false
    onClientEvent!({ type: 'settingsChanged', keys: ['botsEnabled'] })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(badges.at(-1)).toBe(0)
    expect(needsYouCounts).toHaveBeenCalledTimes(2)
    onBotsWritten!()
    onClientEvent!({ type: 'botsChanged', kinds: ['bot'] })
    onClientEvent!({
      type: 'botsChanged',
      kinds: ['items'],
      needsYou: {
        counts: new Proxy(
          {},
          {
            ownKeys: () => {
              throw new Error('must not enumerate bot counts while bots are disabled')
            }
          }
        ),
        at: Date.now()
      }
    })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(listBots).toHaveBeenCalledTimes(listCallsBeforeDisable)

    // Re-enabling bots recounts, and deleting the final bot clears to 0 via onBotsWritten.
    botsEnabled = true
    onClientEvent!({ type: 'settingsChanged', keys: ['botsEnabled'] })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(badges.at(-1)).toBe(1)
    expect(needsYouCounts).toHaveBeenCalledTimes(3)

    bots = []
    onBotsWritten!()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(badges.at(-1)).toBe(0)
    expect(needsYouCounts).toHaveBeenCalledTimes(3)
    sync.stop()
  })

  it('resets tracking when the final registration dies or expires so re-registration sends current work', async () => {
    vi.useFakeTimers()
    const now = Date.now()
    const iosInput = {
      deviceId: 'iphone',
      platform: 'ios',
      token: 'phone',
      filter: { badge: true, clearBadgeOnOpen: true }
    } as const
    let devices: { deviceId: string; pushRegistration?: MobilePushRegistration }[] = [
      {
        deviceId: 'iphone',
        pushRegistration: {
          registrationId: 'r-dead',
          filter: { badge: true, clearBadgeOnOpen: true },
          expiresAt: now + 60_000,
          tokenDigest: mobilePushTokenDigest(iosInput)
        }
      }
    ]
    let currentBotCount = 3
    let sendStatus: 'dead' | 'queued' = 'dead'
    const sentBadges: number[] = []
    const sync = new PushBadgeSync({
      client: {
        send: async ({ registrationIds, notification }) => {
          sentBadges.push(notification.badge ?? -1)
          return {
            ok: true,
            results: registrationIds.map((registrationId) => ({
              registrationId,
              status: sendStatus
            }))
          }
        }
      },
      registry: {
        listDevices: () => devices,
        setPushRegistration: (deviceId, reg) => {
          devices = devices.map((d) =>
            d.deviceId === deviceId ? { ...d, pushRegistration: reg ?? undefined } : d
          )
          return true
        }
      },
      runtime: {
        botItems: {
          needsYouCounts: async (at) => {
            const counts: Record<string, number> =
              currentBotCount > 0 ? { 'bot-1': currentBotCount } : {}
            return {
              counts,
              othersLast: {},
              at
            }
          }
        }
      }
    })

    sync.start()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(sentBadges).toEqual([3])
    expect(devices[0]?.pushRegistration).toBeUndefined()

    // Work clears while no live badge target exists, then the phone re-registers.
    currentBotCount = 0
    sendStatus = 'queued'
    const freshReg: MobilePushRegistration = {
      registrationId: 'r-live',
      filter: { badge: true, clearBadgeOnOpen: true },
      expiresAt: Date.now() + 60_000,
      tokenDigest: mobilePushTokenDigest(iosInput)
    }
    devices = [{ deviceId: 'iphone', pushRegistration: freshReg }]
    sync.noteRegistered('r-live', iosInput, undefined)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(sentBadges).toEqual([3, 0])
    sync.stop()
  })

  it('drops tracking when alert delivery retires the final token and skips idle wakeups past recipient expiry', async () => {
    vi.useFakeTimers()
    const DAY = 24 * 60 * 60_000
    const now = Date.now()
    let devices: { deviceId: string; pushRegistration?: MobilePushRegistration }[] = [
      {
        deviceId: 'iphone',
        pushRegistration: {
          registrationId: 'r1',
          filter: { badge: true, clearBadgeOnOpen: true },
          expiresAt: now + 7 * DAY
        }
      }
    ]
    let onTransition: ((change: AgentPaneChange) => void) | null = null
    const getAgentStatusRowsForPane = vi.fn(() => [])
    const needsYouCounts = vi.fn(async (at: number) => ({
      counts: { 'bot-1': 1 },
      othersLast: {},
      at,
      staleInMs: 14 * DAY
    }))
    const sync = new PushBadgeSync({
      client: {
        send: async ({ registrationIds }) => ({
          ok: true,
          results: registrationIds.map((registrationId) => ({
            registrationId,
            status: 'queued'
          }))
        })
      },
      registry: { listDevices: () => devices, setPushRegistration: () => true },
      runtime: {
        getAgentStatusRowsForPane,
        agentTransitions: {
          subscribeHostLists: (listener) => {
            onTransition = listener
            return () => {}
          }
        },
        botItems: { needsYouCounts }
      }
    })

    sync.start()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(needsYouCounts).toHaveBeenCalledTimes(1)

    // Six idle days with expiry at day 14 and lease at day 7 must cause zero intermediate wakeups.
    await vi.advanceTimersByTimeAsync(6 * DAY)
    expect(needsYouCounts).toHaveBeenCalledTimes(1)

    // Alert delivery retires the final dead registration -> zero subsequent per-pane reads.
    devices = []
    sync.noteRegistrationsChanged()
    onTransition!({
      kind: 'observed',
      paneKey: 'tab-1:leaf',
      workspace: { worktreeId: 'wt-1', sshHostId: null },
      phase: 'needs-you',
      at: Date.now()
    })
    expect(getAgentStatusRowsForPane).not.toHaveBeenCalled()
    sync.stop()
  })

  it('clears its badge share once when push turns Off and sends nothing after stopping', async () => {
    vi.useFakeTimers()
    const later = Date.now() + 60_000
    const devices = Array.from({ length: 25 }, (_, index) => ({
      deviceId: `phone-${index}`,
      pushRegistration: {
        registrationId: `reg-${index}`,
        filter: { badge: true },
        expiresAt: later,
        tokenDigest: `digest-${index}`
      }
    }))
    const sent: { ids: string[]; badge: number | undefined }[] = []
    let onSend: (() => void) | undefined
    const sync = new PushBadgeSync({
      client: {
        send: async ({ registrationIds, notification }) => {
          sent.push({ ids: [...registrationIds], badge: notification.badge })
          onSend?.()
          return {
            ok: true,
            results: registrationIds.map((registrationId) => ({
              registrationId,
              status: 'queued'
            }))
          }
        }
      },
      registry: { listDevices: () => devices, setPushRegistration: () => true },
      runtime: {
        botItems: {
          needsYouCounts: async (now: number) => ({ counts: { b: 2 }, othersLast: {}, at: now })
        }
      }
    })

    sync.start()
    // Stopping mid-delivery must keep the second batch of 20+ phones from going out.
    onSend = () => sync.stop()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(sent.map((entry) => entry.ids.length)).toEqual([20])

    onSend = undefined
    sent.length = 0
    sync.start()
    await vi.advanceTimersByTimeAsync(1_000)
    await sync.stopForModeOff()
    expect(sent.at(-1)?.badge).toBe(0)
    expect(sent.filter((entry) => entry.badge === 0).flatMap((entry) => entry.ids)).toHaveLength(25)
    const afterClear = sent.length
    sync.request(0)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(sent).toHaveLength(afterClear)
  })

  it('ignores a badge send that was in flight across Off and back on', async () => {
    vi.useFakeTimers()
    const later = Date.now() + 60_000
    const devices = Array.from({ length: 25 }, (_, index) => ({
      deviceId: `phone-${index}`,
      pushRegistration: {
        registrationId: `reg-${index}`,
        filter: { badge: true },
        expiresAt: later,
        tokenDigest: `digest-${index}`
      }
    }))
    const sent: { ids: string[]; badge: number | undefined }[] = []
    let release: (() => void) | undefined
    const sync = new PushBadgeSync({
      client: {
        send: async ({ registrationIds, notification }) => {
          sent.push({ ids: [...registrationIds], badge: notification.badge })
          if (sent.length === 1) {
            await new Promise<void>((resolve) => {
              release = resolve
            })
          }
          return {
            ok: true,
            results: registrationIds.map((registrationId) => ({
              registrationId,
              status: 'queued'
            }))
          }
        }
      },
      registry: { listDevices: () => devices, setPushRegistration: () => true },
      runtime: {
        botItems: {
          needsYouCounts: async (now: number) => ({ counts: { b: 2 }, othersLast: {}, at: now })
        }
      }
    })

    sync.start()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(sent).toHaveLength(1)
    const clearing = sync.stopForModeOff()
    sync.start()
    release!()
    await clearing
    // Neither the pre-Off flush nor the obsolete zero clear may send further batches.
    const afterRelease = sent.length
    await vi.advanceTimersByTimeAsync(0)
    expect(sent.slice(afterRelease)).toEqual([])
    expect(sent.filter((entry) => entry.badge === 2 && entry.ids.includes('reg-20'))).toEqual([])

    await vi.advanceTimersByTimeAsync(1_000)
    const resumed = sent.slice(afterRelease).filter((entry) => entry.badge === 2)
    expect(resumed.flatMap((entry) => entry.ids)).toHaveLength(25)
    sync.stop()
  })

  it('does not let a stopped run send once its gateway session wait ends', async () => {
    vi.useFakeTimers()
    const devices = [
      {
        deviceId: 'phone',
        pushRegistration: {
          registrationId: 'reg',
          filter: { badge: true },
          expiresAt: Date.now() + 60_000
        }
      }
    ]
    const delivered: (number | undefined)[] = []
    let onWait: (() => void) | undefined
    const sync = new PushBadgeSync({
      client: {
        send: async ({ registrationIds, notification, stillAllowed }) => {
          onWait?.()
          if (stillAllowed && !stillAllowed()) {
            return { ok: false, reason: 'unreachable' }
          }
          delivered.push(notification.badge)
          return {
            ok: true,
            results: registrationIds.map((registrationId) => ({ registrationId, status: 'queued' }))
          }
        }
      },
      registry: { listDevices: () => devices, setPushRegistration: () => true },
      runtime: {
        botItems: {
          needsYouCounts: async (now: number) => ({ counts: { b: 2 }, othersLast: {}, at: now })
        }
      }
    })

    onWait = () => {
      onWait = undefined
      sync.stop()
    }
    sync.start()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(delivered).toEqual([])
  })

  it('reseeds waiting panes on start after a count finished across Off', async () => {
    vi.useFakeTimers()
    const later = Date.now() + 60_000
    const row = (state: 'working' | 'waiting'): AgentStatusIpcPayload => ({
      paneKey: 'tab-1:leaf',
      worktreeId: 'wt-1',
      state,
      prompt: state === 'waiting' ? 'Approve?' : '',
      connectionId: null,
      receivedAt: Date.now(),
      stateStartedAt: Date.now()
    })
    let rows = [row('working')]
    let releaseCount: (() => void) | undefined
    let holdCount = false
    const badges: number[] = []
    const sync = new PushBadgeSync({
      client: {
        send: async ({ registrationIds, notification }) => {
          badges.push(notification.badge ?? -1)
          return {
            ok: true,
            results: registrationIds.map((registrationId) => ({ registrationId, status: 'queued' }))
          }
        }
      },
      registry: {
        listDevices: () => [
          {
            deviceId: 'iphone',
            pushRegistration: { registrationId: 'r1', filter: { badge: true }, expiresAt: later }
          }
        ],
        setPushRegistration: () => true
      },
      runtime: {
        getAgentStatusSnapshotFn: () => rows,
        getAgentStatusRowsForPane: () => rows,
        bots: { enabled: () => true, list: () => [{ id: 'bot-1' }] },
        onBotsWritten: () => () => {},
        botItems: {
          needsYouCounts: async (now: number) => {
            if (holdCount) {
              await new Promise<void>((resolve) => {
                releaseCount = resolve
              })
            }
            return { counts: {}, othersLast: {}, at: now }
          }
        },
        agentTransitions: { subscribeHostLists: () => () => {} },
        onClientEvent: () => () => {}
      }
    })

    holdCount = true
    sync.start()
    await vi.advanceTimersByTimeAsync(1_000)
    const clearing = sync.stopForModeOff()
    // The held count seeds from the snapshot after Off has already reset the tracker.
    releaseCount!()
    await clearing
    await vi.advanceTimersByTimeAsync(0)
    // While Off, nothing watches transitions, so this change is only visible to a fresh seed.
    rows = [row('waiting')]
    holdCount = false
    badges.length = 0
    sync.start()
    await vi.advanceTimersByTimeAsync(1_000)
    expect(badges).toEqual([1])
    sync.stop()
  })
})

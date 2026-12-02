// Guards PR #52840: the daemon inventories that kept agy chats ask for stay a fixed number per
// period, however many chats, holds or launches there are.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nativeChatScratchFolderName } from '../native-chat/conversation-files/native-chat-scratch-folder'

type Ask = { chatKey: string; relayId?: string }
const runningChats = vi.fn(
  async (_asks: readonly Ask[]): Promise<ReadonlySet<string> | null> => new Set()
)
// Both lookups ask through one spy; a chat it names runs one relay.
vi.mock('../provider-relay/provider-relay-running-chats', () => ({
  providerRelayRunningChats: (asks: readonly Ask[]) => runningChats(asks),
  providerRelayRunningRelays: async (asks: readonly Ask[]) => {
    const running = await runningChats(asks)
    return (
      running && {
        relaysByChat: new Map([...running].map((chat) => [chat, [`relay-of-${chat}`]])),
        reservedChats: new Set<string>()
      }
    )
  }
}))

const { AgyAccountSelection } = await import('./agy-account-selection')
const { acpPrivateTempConnect } = await import('../acp/launch/acp-private-temp')
const { installProviderRelayRoute } = await import('../provider-relay/provider-relay-route')
// Chats here can be kept (macOS/Linux desktop), so each gets a chat folder.
installProviderRelayRoute({
  current: async () => null,
  all: async () => [],
  appVersion: 'test',
  idleStopMs: () => null
})

const MINUTE = 60_000

function lostAgy() {
  const exits: ((exit?: { outcomeLost?: true }) => void)[] = []
  return {
    onExit: (listener: (exit?: { outcomeLost?: true }) => void) => void exits.push(listener),
    lose: () => exits.forEach((exit) => exit({ outcomeLost: true }))
  }
}

afterEach(() => {
  vi.useRealTimers()
  runningChats.mockReset()
})

describe('unproven agy exits', () => {
  it.each([10, 100])(
    'ask the daemons about %i held chats only when an agy starts, at most every 2 minutes, never while idle or once none is held',
    async (chats) => {
      vi.useFakeTimers()
      const selection = new AgyAccountSelection()
      selection.note({ selectedAccountId: 'a', accounts: [{ id: 'a', email: null }] })
      const ids = Array.from({ length: chats }, (_, index) => `chat-${index}`)
      // Every held chat still runs, so every hold stays.
      runningChats.mockImplementation(async () => new Set(ids))
      for (const sessionId of ids) {
        const agy = lostAgy()
        selection.started(agy)
        selection.spawned(agy, { sessionId, key: 'a', relayId: `relay-${sessionId}` })
        agy.lose()
      }
      await vi.advanceTimersByTimeAsync(2 * MINUTE)
      expect(runningChats).toHaveBeenCalledTimes(1)
      // The daemons are asked about the held agys' own relays alone, never every relay they run.
      expect(runningChats.mock.calls[0][0]).toEqual(
        ids.map((sessionId) => ({ chatKey: sessionId, relayId: `relay-${sessionId}` }))
      )
      // An unchanged answer asks nothing more while Orca sits idle.
      await vi.advanceTimersByTimeAsync(60 * MINUTE)
      expect(runningChats).toHaveBeenCalledTimes(1)
      // An agy starting asks again, and a burst of starts asks once per 2 minutes.
      for (let index = 0; index < chats; index++) {
        selection.started(lostAgy())
      }
      await vi.advanceTimersByTimeAsync(0)
      expect(runningChats).toHaveBeenCalledTimes(2)
      for (let index = 0; index < chats; index++) {
        selection.started(lostAgy())
      }
      await vi.advanceTimersByTimeAsync(2 * MINUTE)
      expect(runningChats).toHaveBeenCalledTimes(3)
      // Each chat's next agy ends its hold; the last one stops the rechecks.
      for (const sessionId of ids) {
        const next = lostAgy()
        selection.started(next)
        selection.spawned(next, { sessionId, key: 'a', relayId: `relay-next-${sessionId}` })
      }
      selection.started(lostAgy())
      await vi.advanceTimersByTimeAsync(60 * MINUTE)
      expect(runningChats).toHaveBeenCalledTimes(3)
    }
  )
})

describe('chat temp folder sweeps', () => {
  it.each([10, 100])(
    'ask the daemons once per 5 minutes across %i launches while an earlier agent runs',
    async (launches) => {
      vi.useFakeTimers({ toFake: ['Date'] })
      const data = await mkdtemp(join(tmpdir(), 'agy-sweep-'))
      const dataRoot = join(data, 'acp-temp', 'antigravity')
      // An earlier run's agent the daemons still list keeps a sweep from finishing.
      const keptFolder = join(dataRoot, nativeChatScratchFolderName('kept-chat').slice(0, 16))
      await mkdir(keptFolder, { recursive: true })
      await writeFile(join(keptFolder, '.orca-chat'), 'kept-chat\nkept-relay')
      runningChats.mockImplementation(async () => new Set(['kept-chat']))
      const launch = (sessionId: string) =>
        acpPrivateTempConnect(
          { spec: { agent: 'antigravity' }, dataDirectory: data, connect: () => ({ onExit() {} }) },
          () => {},
          sessionId
        )
      // Only the root holding chat folders asks; a short-path root of its own holds none.
      const first = await launch(`launch-${launches}-0`)
      await vi.waitFor(() => expect(runningChats).toHaveBeenCalledTimes(1))
      // Asked about the one earlier chat, whatever else the daemons run.
      expect(runningChats.mock.calls[0][0]).toEqual([
        { chatKey: 'kept-chat', relayId: 'kept-relay' }
      ])
      for (let index = 1; index < launches; index++) {
        await launch(`launch-${launches}-${index}`)
      }
      expect(runningChats).toHaveBeenCalledTimes(1)
      vi.setSystemTime(Date.now() + 5 * MINUTE + 1)
      await launch(`launch-${launches}-late`)
      await vi.waitFor(() => expect(runningChats).toHaveBeenCalledTimes(2))
      await rm(data, { recursive: true, force: true })
      const root = dirname(first.env.TMPDIR)
      if (!root.startsWith(data)) {
        await rm(root, { recursive: true, force: true })
      }
    }
  )
})

import { Readable } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { RelayedProviderOutput } from '../../provider-relay/relayed-provider-output'
import { RelayedProviderContinuation } from '../../provider-relay/relayed-provider-continuation'
import { relayAckFlags } from '../../provider-relay/relayed-provider-cut-keys'
import { ProviderRelayCarriedWork } from '../../provider-relay/provider-relay-carried-work'
import { createCodexRelayAckFloor } from './codex-relay-ack-floor'
import { CODEX_RELAY_ITEM_CONTINUATION } from './codex-relay-item-continuation'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { createCodexJournalTranslator } from '../structured/journal/codex-structured-journal-translation'
import { seedKeptCodexCommandOutput } from '../structured/threads/codex-kept-turn-ordinals'
import { openKeptCodexState } from '../structured/threads/codex-kept-snapshot'
import { KeptProviderRelayUnreachableError } from '../../provider-relay/provider-relay-kept-rebind'
import { AgentSessionStartFailure } from '../../native-chat/agent-session-wire/startup/structured-agent-session-start-failure'
import { readCodexThreadItem } from '../structured/items/codex-thread-item-identity'

const item = (method: string, id: string, status = 'inProgress') =>
  JSON.stringify({ method, params: { threadId: 't', item: { type: 'agentMessage', id, status } } })
const settle = () => new Promise((resolve) => setImmediate(resolve))

describe('codex rows across a reattach', () => {
  it("keeps an item's start until the reader took its end, not just until its end was handed on", () => {
    const floor = createCodexRelayAckFloor()
    floor.observe(1, item('item/started', 'a'))
    floor.observe(2, '{"method":"item/agentMessage/delta","params":{"itemId":"a"}}')
    floor.observe(3, item('item/completed', 'a', 'completed'))
    // The reader took only through 2: a crash now replays from 3, so a's start must stay.
    expect(floor.floor(2)).toBe(1)
    expect(floor.floor(3)).toBe(null)
    expect(floor.floor(2)).toBe(null)
  })

  it('moves an item a cap-cut replay starts inside to one continuation row, the same on every attach', async () => {
    const delta = (id: string) =>
      JSON.stringify({ method: 'item/agentMessage/delta', params: { threadId: 't', itemId: id } })
    const attach = async () => {
      const stdout = new Readable({ read() {} })
      const seen: string[] = []
      stdout.on('data', (chunk: Buffer) => seen.push(...chunk.toString().trim().split('\n')))
      const acks: string[] = []
      const output = new RelayedProviderOutput({
        stdout,
        ackFloor: createCodexRelayAckFloor(),
        passWhileHeld: () => false,
        durable: async () => true,
        ack: async (seq, keepFrom) => {
          acks.push(`${seq} keep ${keepFrom}`)
        }
      })
      output.restartAt(10)
      // a started before the daemon dropped lines through 10; b starts inside the replay.
      output.line('relayData', 11, delta('a'))
      output.line('relayData', 12, item('item/started', 'b'))
      output.line('relayData', 13, delta('b'))
      output.continueWith(
        new RelayedProviderContinuation(CODEX_RELAY_ITEM_CONTINUATION, 'r1', 10, 13)
      )
      await output.release()
      await settle()
      await output.settle()
      const ids = seen.map((line) => {
        const { params }: { params: { itemId?: string; item?: { id: string } } } = JSON.parse(line)
        return params.itemId ?? params.item?.id
      })
      return { ids, acks }
    }
    const first = await attach()
    // a's saved row keeps its text; the cut part goes to its own row. b, whole, keeps its id.
    expect(first.ids).toEqual(['relay:r1:11:a', 'b', 'b'])
    // The continuation is kept from its first line, so the next attach replays it whole again.
    expect(first.acks).toEqual(['13 keep 11'])
    const second = await attach()
    expect(second.ids).toEqual(first.ids)
  })

  it('a cap-cut replay never overwrites the saved row, and the item ends whole on it', async () => {
    const rows = new Map<string, string>()
    const translatorFor = () =>
      createCodexJournalTranslator({
        sink: {
          appendItem: (identity, body) =>
            rows.set(agentJournalItemKey(identity), JSON.stringify(body)),
          appendTombstone: (identity) => rows.delete(agentJournalItemKey(identity)),
          publish: () => {}
        }
      })
    const msg = { type: 'agentMessage', id: 'msg_0', text: '' }
    const at = { threadId: 't', turnId: 'turn-a' }
    const delta = (text: string) =>
      JSON.stringify({
        method: 'item/agentMessage/delta',
        params: { ...at, itemId: 'msg_0', delta: text }
      })
    // The last run saved "Hello " before Orca quit.
    const first = translatorFor()
    const send = (translator: typeof first, line: string) => {
      const { method, params }: { method: string; params: Record<string, unknown> } =
        JSON.parse(line)
      translator.handle({ type: 'notification', sessionId: 's', threadId: 't', method, params })
    }
    send(
      first,
      JSON.stringify({ method: 'turn/started', params: { threadId: 't', turn: { id: 'turn-a' } } })
    )
    send(
      first,
      JSON.stringify({
        method: 'item/completed',
        params: { ...at, item: { type: 'userMessage', id: 'u', content: [] } }
      })
    )
    send(first, JSON.stringify({ method: 'item/started', params: { ...at, item: msg } }))
    send(first, delta('Hello '))
    first.flush()
    const saved = [...rows.entries()]
    expect(saved).toHaveLength(1)

    // Each launch reattaches; the daemon dropped the item's start at its file cap (through 10).
    const reattach = async (lines: string[]) => {
      const translator = translatorFor()
      translator.seedTurnOrdinals('t', 'turn-a', ['u', 'msg_0'])
      const stdout = new Readable({ read() {} })
      stdout.setEncoding('utf8').on('data', (chunk: string) =>
        chunk
          .trim()
          .split('\n')
          .forEach((line) => send(translator, line))
      )
      const output = new RelayedProviderOutput({
        stdout,
        ackFloor: createCodexRelayAckFloor(),
        passWhileHeld: () => false,
        ack: async () => {}
      })
      output.restartAt(10)
      lines.forEach((line, i) => output.line('relayData', 11 + i, line))
      output.continueWith(
        new RelayedProviderContinuation(CODEX_RELAY_ITEM_CONTINUATION, 'r1', 10, 10 + lines.length)
      )
      await output.release()
      await settle()
      translator.flush()
    }
    await reattach([delta('world')])
    await reattach([delta('world')])
    // The saved row keeps its text; the cut part is one more row, the same on both attaches.
    expect(rows.get(saved[0]![0])).toBe(saved[0]![1])
    expect(rows.size).toBe(2)

    const completed = JSON.stringify({
      method: 'item/completed',
      params: { ...at, item: { ...msg, text: 'Hello world' } }
    })
    await reattach([delta('world'), completed])
    // The end carries the whole message: it lands on the saved row, and the continuation goes.
    expect([...rows.keys()]).toEqual([saved[0]![0]])
    expect(rows.get(saved[0]![0])).toContain('Hello world')
  })

  it('a replay that starts mid-command streams onto its row, keeping its command and earlier output', async () => {
    const rows = new Map<string, string>()
    const translatorFor = () =>
      createCodexJournalTranslator({
        sink: {
          appendItem: (identity, body) =>
            rows.set(agentJournalItemKey(identity), JSON.stringify(body)),
          appendTombstone: (identity) => rows.delete(agentJournalItemKey(identity)),
          publish: () => {}
        }
      })
    const at = { threadId: 't', turnId: 'turn-a' }
    const command = { type: 'commandExecution', id: 'cmd', command: 'seq 1 9', cwd: '/w' }
    const send = (
      translator: ReturnType<typeof translatorFor>,
      method: string,
      params: Record<string, unknown>
    ) =>
      translator.handle({
        type: 'notification',
        sessionId: 's',
        threadId: 't',
        method,
        params: { ...at, ...params }
      })
    const first = translatorFor()
    send(first, 'turn/started', { turn: { id: 'turn-a' } })
    send(first, 'item/started', { item: { ...command, status: 'inProgress' } })
    send(first, 'item/commandExecution/outputDelta', { itemId: 'cmd', delta: 'line-one\n' })
    first.flush()
    const saved = [...rows.entries()].find(([, body]) => body.includes('line-one'))
    expect(saved).toBeDefined()
    // The next launch replays from its cursor, past the command's start; Codex's history has it.
    const next = translatorFor()
    const running = readCodexThreadItem({ ...command, status: 'inProgress' })
    const identities = next.seedRunningItems('t', 'turn-a', running ? [running] : [])
    const journal = {
      reads: {
        itemBody: async (key: string) => {
          const body = rows.get(key)
          return body ? JSON.parse(body) : null
        }
      }
    }
    await seedKeptCodexCommandOutput(next, journal, [
      {
        threadId: 't',
        turnId: 'turn-a',
        status: 'inProgress',
        items: [],
        running: [{ itemId: 'cmd', identity: identities[0]! }]
      }
    ])
    send(next, 'item/commandExecution/outputDelta', { itemId: 'cmd', delta: 'line-two\n' })
    next.flush()
    expect(rows.get(saved![0])).toContain('seq 1 9')
    expect(rows.get(saved![0])).toContain('line-one\\nline-two')
    send(next, 'item/completed', {
      item: { ...command, status: 'completed', aggregatedOutput: '1\n2\n3\n', exitCode: 0 }
    })
    next.flush()
    expect(rows.get(saved![0])).toContain('seq 1 9')
    expect(rows.get(saved![0])).toContain('3')
  })

  it('a crash replay inside a command the spool cut never shows its saved lines twice', () => {
    const at = { threadId: 't', turnId: 'turn-a' }
    const started = JSON.stringify({
      method: 'item/started',
      params: { ...at, item: { type: 'commandExecution', id: 'cmd', status: 'inProgress' } }
    })
    const tick = (n: number) =>
      JSON.stringify({
        method: 'item/commandExecution/outputDelta',
        params: { ...at, itemId: 'cmd', delta: `tick ${n}\n` }
      })
    const key = JSON.stringify(['t', 'cmd'])
    // As the relay wraps it, so what the floor names on each ack reaches the daemon.
    const floor = new ProviderRelayCarriedWork([]).withFloor(createCodexRelayAckFloor())
    floor.observe(1, started)
    for (const n of [2, 3, 4]) {
      floor.observe(n, tick(n))
    }
    // The daemon's file cap let lines through 3 go: the command's start is gone.
    floor.released?.(3)
    expect(relayAckFlags(floor, true, false, null, 4, 4)).toEqual({
      cut: true,
      cutKeys: [key],
      savedThrough: 4
    })
    // Later acks still name it, with the journal's latest save point.
    expect(relayAckFlags(floor, false, false, null, 4, 4)).toMatchObject({ cutKeys: [key] })

    // SIGKILL; the replay starts past the cut, inside the command, at line 4 (saved already).
    const next = createCodexRelayAckFloor()
    const replay = new RelayedProviderContinuation(
      CODEX_RELAY_ITEM_CONTINUATION,
      'r1',
      3,
      6,
      null,
      new Set([key]),
      4
    )
    const completed = JSON.stringify({
      method: 'item/completed',
      params: { ...at, item: { type: 'commandExecution', id: 'cmd', status: 'completed' } }
    })
    expect(replay.lines(4, tick(4), next)).toEqual([])
    // The rest goes on the command's own row, and this attach names it until it ends.
    expect(replay.lines(5, tick(5), next)).toEqual([tick(5)])
    expect(next.cutKeys?.()).toEqual([key])
    expect(replay.lines(6, completed, next)).toEqual([completed])
    next.observe(6, completed)
    // Until the reader takes its end, a crash still replays from inside it: still named.
    next.floor(5)
    expect(next.cutKeys?.()).toEqual([key])
    // Its end is named once as nothing, so the daemon's record drops it.
    next.floor(6)
    expect(next.namesEveryAck).toBe(true)
    expect(next.cutKeys?.()).toEqual([])
    expect(next.namesEveryAck).toBe(false)
  })

  it("gives a kept agent back to the daemon, never ending it, when the chat's own state can't be read", async () => {
    let asked = 0
    const kept: string[] = []
    const opening = openKeptCodexState({
      connection: {
        request: async () => {
          asked += 1
          throw new Error('timed out')
        },
        relay: {
          reattached: true,
          ownServer: true,
          releaseOutput: async () => {},
          endedWork: () => undefined,
          openWork: () => undefined,
          keep: async () => {
            kept.push('kept')
          }
        }
      },
      translator: createCodexJournalTranslator({
        sink: { appendItem: () => {}, appendTombstone: () => {}, publish: () => {} }
      }),
      chatKey: 'chat',
      threadId: 'main',
      journal: null,
      timeoutMs: 1_000,
      onError: () => {}
    })
    const failure: unknown = await opening.catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(AgentSessionStartFailure)
    expect(failure).toMatchObject({ cause: expect.any(KeptProviderRelayUnreachableError) })
    // Asked again once before giving up; the agent is kept, not closed.
    expect(asked).toBeGreaterThanOrEqual(2)
    expect(kept).toEqual(['kept'])
  })
})

// A wake sent to a dead link is lost, so a message waits until the link is found dead and redialed.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ConnectorWakeChannel } from './connector-wake-channel'
import { FakeWakeSockets } from './fake-wake-socket.test-fixture'

let sockets: FakeWakeSockets
let channel: ConnectorWakeChannel
const nextLook = () => channel.nextPoll(new AbortController().signal, () => false)

beforeEach(async () => {
  vi.useFakeTimers({ now: 1_800_000_000_000 })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  sockets = new FakeWakeSockets()
  channel = new ConnectorWakeChannel({
    token: async () => ({ token: 'invented-token' }),
    random: () => 0.5,
    socketFactory: sockets.factory
  })
  channel.offer({ wakeUrl: 'wss://wake.example.test/v1', safetyPollMs: 180_000 })
  await vi.advanceTimersByTimeAsync(0)
  sockets.last?.accept()
  await nextLook()
  channel.polled()
})

afterEach(() => {
  channel.stop()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('replaces a link that died without a close and looks once for the work it missed', async () => {
  const [dead] = sockets.dialed
  dead.autoAck = false
  await vi.advanceTimersByTimeAsync(36_500)
  expect(dead.closed).toBe(true)
  expect(sockets.dialed).toHaveLength(2)
  sockets.last?.accept()
  expect(await nextLook()).toEqual({ holdMs: 0 })
  channel.polled()
  let lookedAgain = false
  void nextLook().then(() => (lookedAgain = true))
  await vi.advanceTimersByTimeAsync(5_000)
  expect(lookedAgain).toBe(false)
})

it('keeps a link whose answer is slow, or waited unread while the process was held back', async () => {
  const [socket] = sockets.dialed
  socket.autoAck = false
  const answer = () => socket.emit('message', Buffer.from('{"type":"keepalive-ack"}'))
  await vi.advanceTimersByTimeAsync(12_500 + 9_000)
  answer()
  await vi.advanceTimersByTimeAsync(25_000)
  expect(socket.sent).toHaveLength(2)
  vi.setSystemTime(1_800_003_600_000)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(socket.sent).toHaveLength(3)
  answer()
  await vi.advanceTimersByTimeAsync(20_000)
  expect(socket.closed).toBe(false)
  expect(sockets.dialed).toHaveLength(1)
})

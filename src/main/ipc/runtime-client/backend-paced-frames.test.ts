import { beforeEach, expect, it, vi } from 'vitest'
import { recordRolloutPayload } from '../../updater/rollout/rollout-flags'
import { forwardPacedFramesToBackend } from './backend-paced-frames'

vi.mock('../../persistence/loading-store/user-data-path', () => ({
  getCanonicalUserDataPath: () => '/nonexistent-paced-frames-test'
}))

const sent: unknown[] = []
let connected = false
let connectionChanged = (): void => {}
type Backend = Parameters<typeof forwardPacedFramesToBackend>[0]
const connection = () => ({
  connected,
  unavailable: false,
  phase: 'ready' as const,
  incarnation: null
})
const backend: Backend = {
  callRuntimeControl: async (_method, params) => {
    sent.push(params)
  },
  getConnectionState: connection,
  onConnectionStateChanged: (listener) => {
    connectionChanged = () => listener(connection())
    return () => {
      connectionChanged = () => {}
    }
  }
}
const serve = (entry: unknown): Promise<void> =>
  recordRolloutPayload({ rollout: { version: 1, flags: { 'mobile-paced-frames': entry } } })
const told = (entry: unknown): unknown =>
  expect.objectContaining({ channel: 'mobile:pacedFrames', args: [entry] })

beforeEach(() => {
  sent.length = 0
  connected = false
})

it('tells the backend each new entry, and again whenever it reconnects', async () => {
  const stop = forwardPacedFramesToBackend(backend)
  await serve({ state: 'on' })
  expect(sent).toEqual([])
  connected = true
  connectionChanged()
  await vi.waitFor(() => expect(sent.at(-1)).toEqual(told({ state: 'on' })))
  await serve({ state: 'off' })
  expect(sent.at(-1)).toEqual(told({ state: 'off' }))
  stop()
  sent.length = 0
  await serve({ state: 'on' })
  expect(sent).toEqual([])
})

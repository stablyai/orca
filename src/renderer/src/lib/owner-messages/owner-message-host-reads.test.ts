import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { noteBotHostCameBack } from '@/lib/bot-host-link-read'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { createOwnerMessageHostReads, type OwnerMessageList } from './owner-message-host-reads'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: vi.fn() }))
vi.mock('./owner-message-hosts', () => ({
  readOwnerMessageHosts: () => [
    { hostId: 'runtime:box', target: { kind: 'environment', environmentId: 'box' }, name: 'Box' }
  ],
  subscribeOwnerMessageHosts: () => () => {}
}))

const list = (title: string): OwnerMessageList => ({
  messages: [
    {
      id: 'm1',
      kind: 'note',
      worktreeId: null,
      paneKey: null,
      orcaSessionId: null,
      title,
      body: '',
      createdAt: 1,
      updatedAt: 1,
      state: 'open',
      revision: 1,
      closedAt: null,
      closedBy: null,
      replies: null,
      answerText: null,
      closeNote: null,
      agent: null,
      model: null
    }
  ]
})

let answers: ((value: OwnerMessageList) => void)[]

beforeEach(() => {
  vi.stubGlobal('window', new EventTarget())
  answers = []
  vi.mocked(callRuntimeRpc).mockImplementation(
    () =>
      new Promise((resolve) => {
        answers.push((value: OwnerMessageList) => resolve(value))
      })
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

const titleOf = (reads: ReturnType<typeof createOwnerMessageHostReads>): string | undefined =>
  reads.reads.get('runtime:box')?.value?.messages[0]?.title

describe("a message host's reads", () => {
  it("drop an answer sent before the host's event stream came back, and read the host again", async () => {
    const reads = createOwnerMessageHostReads({ onChange: () => {} })
    reads.start()
    expect(answers).toHaveLength(1)

    noteBotHostCameBack('runtime:box')
    answers[0](list('from before the outage'))
    await vi.waitFor(() => expect(answers).toHaveLength(2))
    expect(reads.reads.get('runtime:box')?.value).toBeNull()

    answers[1](list('from after it'))
    await vi.waitFor(() => expect(titleOf(reads)).toBe('from after it'))
    reads.stop()
  })

  it('drop a held answer sent before a later read was asked for', async () => {
    const reads = createOwnerMessageHostReads({ onChange: () => {} })
    reads.start()
    answers[0](list('first'))
    await vi.waitFor(() => expect(titleOf(reads)).toBe('first'))

    reads.readOne('runtime:box')
    reads.readOne('runtime:box')
    answers[1](list('sent before the change'))
    await vi.waitFor(() => expect(answers).toHaveLength(3))
    expect(titleOf(reads)).toBe('first')

    answers[2](list('after the change'))
    await vi.waitFor(() => expect(titleOf(reads)).toBe('after the change'))
    reads.stop()
  })
})

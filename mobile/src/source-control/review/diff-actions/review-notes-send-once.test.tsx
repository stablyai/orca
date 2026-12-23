import { useReducer, useState } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { DiffComment } from '../../../../../src/shared/file-review/diff-comment-types'
import { createFakeRpcClient } from '../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { RpcResponse } from '../../../transport/rpc/rpc-wire-types'
import type { ReviewScreenState } from '../diff-state/mobile-diff-review-screen-model'
import {
  NO_REVIEW_SHEETS,
  reduceReviewSheets,
  reviewSheetIntents
} from './mobile-diff-review-sheets'
import { useMobileDiffReviewSendActions } from './use-mobile-diff-review-send-actions'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))
vi.mock('../../../platform/haptics/haptics', () => ({
  triggerError: () => {},
  triggerSelection: () => {}
}))
vi.mock('../../../platform/clipboard/clipboard', () => ({ useClipboardWriter: () => ({}) }))
vi.mock('../../../host-update-notice/HostUpdateNotice', () => ({
  useHostUpdateToast: () => ({ message: '' })
}))

const note = (id: string): DiffComment => ({
  id,
  worktreeId: 'w',
  filePath: 'a.ts',
  side: 'modified',
  lineNumber: 1,
  body: id,
  createdAt: 1
})

const readyState = (): ReviewScreenState => ({
  kind: 'ready',
  status: { entries: [] },
  branchCompare: null,
  comments: [note('first'), note('second')],
  reviewState: { version: 1, files: {} }
})
const ACCEPTED: RpcResponse = { id: 'r', ok: true, result: { send: { accepted: true } } }
const NO_STATUS_METHOD: RpcResponse = {
  id: 'r',
  ok: false,
  error: { code: 'method_not_found', message: 'Unknown method' }
}
const agentStatus = (status: 'permission' | 'idle'): RpcResponse => ({
  id: 'r',
  ok: true,
  result: { agentStatus: { handle: 't1', isRunningAgent: true, status } }
})
const sentIds = (comments: readonly DiffComment[]) =>
  comments.filter((comment) => comment.sentAt !== undefined).map((comment) => comment.id)

let root: ReactTestRenderer | null = null
afterEach(() => act(() => root?.unmount()))

type SendActions = ReturnType<typeof useMobileDiffReviewSendActions>

function renderSendActions({
  hostCapabilities = [],
  readAgentStatus = () => NO_STATUS_METHOD,
  save = async () => {},
  trackScreenState = false
}: {
  hostCapabilities?: readonly string[]
  readAgentStatus?: () => RpcResponse
  save?: () => Promise<void>
  trackScreenState?: boolean
} = {}) {
  const host = createFakeRpcClient()
  const client: RpcClient = {
    ...host,
    sendRequest: async (...args) =>
      args[0] === 'terminal.agentStatus' ? readAgentStatus() : host.sendRequest(...args)
  }
  const saved: DiffComment[][] = []
  let actions!: SendActions
  function Screen() {
    const [, setActionError] = useState<string | null>(null)
    const [, dispatch] = useReducer(reduceReviewSheets, NO_REVIEW_SHEETS)
    const [screenState, setScreenState] = useState(readyState)
    actions = useMobileDiffReviewSendActions({
      client,
      connState: 'connected',
      hostCapabilities,
      worktreeId: 'w',
      screenState,
      setActionError,
      sheets: reviewSheetIntents(dispatch),
      saveReviewNotes: async (comments) => {
        saved.push(comments)
        await save()
        if (trackScreenState) {
          setScreenState((prev) => ({ ...prev, comments }))
        }
      }
    })
    return null
  }
  act(() => {
    root = create(<Screen />)
  })
  return {
    client: host,
    saved,
    send: (terminal: string, comments: readonly DiffComment[]) =>
      actions.sendPromptToTerminal(terminal, comments),
    launch: (comments: readonly DiffComment[]) => actions.createTerminalAndSend(comments)
  }
}

it('sends each note once while a send waits, and lets a failed one go again', async () => {
  const { client, send, launch } = renderSendActions({
    hostCapabilities: [
      'agent.launch.v2',
      'agent.launch.replay.v1',
      'agent.launch.replay-required.v1'
    ]
  })
  await act(async () => {
    void send('t1', [note('first')])
    void send('t1', [note('first')])
    void launch([note('first')])
    void send('t1', [note('first'), note('second')])
  })
  const sent = () => client.requests.map(({ method, args }) => [method, args[1]])
  const FIRST = [
    'terminal.send',
    { terminal: 't1', text: 'File: a.ts\nLine: 1\nUser comment: "first"', enter: true }
  ]
  const SECOND = [
    'terminal.send',
    { terminal: 't1', text: 'File: a.ts\nLine: 1\nUser comment: "second"', enter: true }
  ]
  expect(sent()).toEqual([FIRST, SECOND])

  await act(async () => client.requests[0].reject(new Error('Network down')))
  await act(async () => {
    void send('t1', [note('first'), note('second')])
  })
  expect(sent()).toEqual([FIRST, SECOND, FIRST])
})

it('keeps both notes marked sent when sends to two agents settle before a render', async () => {
  const { client, saved, send } = renderSendActions({ trackScreenState: true })
  await act(async () => {
    void send('t1', [note('first')])
    void send('t2', [note('second')])
  })
  await act(async () => {
    for (const request of client.requests) {
      request.resolve(ACCEPTED)
    }
  })
  expect(saved.map(sentIds)).toEqual([['first'], ['first', 'second']])
})

it('does not carry a failed save’s sent marker into the next send', async () => {
  let failSave = true
  const { client, saved, send } = renderSendActions({
    save: async () => {
      if (failSave) {
        throw new Error('Save failed')
      }
    }
  })
  await act(async () => {
    void send('t1', [note('first')])
  })
  await act(async () => {
    client.requests[0].resolve(ACCEPTED)
  })
  failSave = false
  await act(async () => {
    void send('t2', [note('second')])
  })
  await act(async () => {
    client.requests[1].resolve(ACCEPTED)
  })
  expect(saved.map(sentIds)).toEqual([['first'], ['second']])
})

it('types nothing and keeps the note unsent until the agent’s question is answered', async () => {
  let status = agentStatus('permission')
  const { client, saved, send } = renderSendActions({ readAgentStatus: () => status })
  await act(async () => {
    void send('t1', [note('first')])
  })
  expect([client.requests, saved]).toEqual([[], []])

  status = agentStatus('idle')
  await act(async () => {
    void send('t1', [note('first')])
  })
  await act(async () => {
    client.requests[0].resolve(ACCEPTED)
  })
  expect(saved.map(sentIds)).toEqual([['first']])
})

it.each<[string, () => RpcResponse]>([
  [
    'the status request times out',
    () => {
      throw new Error('Request timed out: terminal.agentStatus')
    }
  ],
  ['the status reply is unreadable', () => ({ id: 'r', ok: true, result: 'busy' })],
  [
    'the terminal is a plain shell',
    () => ({
      id: 'r',
      ok: true,
      result: { agentStatus: { handle: 't1', isRunningAgent: false, status: null } }
    })
  ]
])('still sends the note when %s', async (_case, readAgentStatus) => {
  const { client, saved, send } = renderSendActions({ readAgentStatus })
  await act(async () => {
    void send('t1', [note('first')])
  })
  expect(client.requests.map(({ method }) => method)).toEqual(['terminal.send'])
  await act(async () => {
    client.requests[0].resolve(ACCEPTED)
  })
  expect(saved.map(sentIds)).toEqual([['first']])
})

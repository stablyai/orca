import { useReducer, useState } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { DiffComment } from '#shared/file-review/diff-comment-types'
import { formatDiffComments } from '#shared/file-review/diff-comments-format'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import { markRpcDeliveryUnknown } from '../../../transport/rpc/rpc-delivery-ambiguity'
import type { RpcResponse } from '../../../transport/rpc/rpc-wire-types'
import type { ReviewScreenState } from '../diff-state/mobile-diff-review-screen-model'
import { updateMobileDiffComment } from '../review-notes/mobile-diff-comment-edit'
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

const readyState = (comments: DiffComment[]): ReviewScreenState => ({
  kind: 'ready',
  status: { entries: [] },
  branchCompare: null,
  comments,
  reviewState: { version: 1, files: {} }
})
const ACCEPTED: RpcResponse = { id: 'r', ok: true, result: { send: { accepted: true } } }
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
  readAgentStatus,
  hostCapabilities = readAgentStatus ? ['terminal.agent-status-no-retry.v1'] : [],
  save = async () => {},
  trackScreenState = false,
  comments = [note('first'), note('second')]
}: {
  readAgentStatus?: () => RpcResponse
  hostCapabilities?: readonly string[]
  save?: () => Promise<void>
  trackScreenState?: boolean
  comments?: DiffComment[]
} = {}) {
  const host = createFakeRpcClient()
  const client: RpcClient = {
    ...host,
    sendRequest: async (...args) =>
      readAgentStatus && args[0] === 'terminal.agentStatus'
        ? readAgentStatus()
        : host.sendRequest(...args)
  }
  const saved: DiffComment[][] = []
  let actions!: SendActions
  let replaceNotes!: (comments: DiffComment[]) => void
  let edit!: (id: string, body: string) => void
  function Screen() {
    const [, setActionError] = useState<string | null>(null)
    const [, dispatch] = useReducer(reduceReviewSheets, NO_REVIEW_SHEETS)
    const [screenState, setScreenState] = useState(() => readyState(comments))
    replaceNotes = (notes) => setScreenState((prev) => ({ ...prev, comments: notes }))
    edit = (id, body) =>
      setScreenState((prev) =>
        prev.kind === 'ready'
          ? {
              ...prev,
              comments: updateMobileDiffComment(prev.comments, { id, body, updatedAt: 2 }).comments
            }
          : prev
      )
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
    replace: (comments: DiffComment[]) => replaceNotes(comments),
    edit: (id: string, body: string) => edit(id, body),
    send: (terminal: string, comments: readonly DiffComment[]) =>
      actions.sendNotes({ id: terminal, terminal, title: terminal }, comments),
    sendToChat: (sessionId: string, comments: readonly DiffComment[]) =>
      actions.sendNotes({ id: sessionId, sessionId, title: 'Chat', agent: 'claude' }, comments),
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
    {
      terminal: 't1',
      text: 'File: a.ts\nLine: 1\nUser comment: "first"',
      enter: true,
      interactivePromptSeen: null,
      screenQuestionSeen: 'hidden',
      clientWriteId: expect.any(String)
    }
  ]
  const SECOND = [
    'terminal.send',
    {
      terminal: 't1',
      text: 'File: a.ts\nLine: 1\nUser comment: "second"',
      enter: true,
      interactivePromptSeen: null,
      screenQuestionSeen: 'hidden',
      clientWriteId: expect.any(String)
    }
  ]
  expect(sent()).toEqual([FIRST, SECOND])

  await act(async () => client.requests[0].reject(new Error('Network down')))
  await act(async () => {
    void send('t1', [note('first'), note('second')])
  })
  expect(sent()).toEqual([FIRST, SECOND, FIRST])
})

it('never types the noted code, which a shell would run, and still marks the note sent', async () => {
  const noted = { ...note('first'), selectedText: 'cd .\ntouch EXECUTED' }
  const { client, saved, send } = renderSendActions({ comments: [noted] })
  await act(async () => {
    void send('t1', [noted])
  })
  expect(client.requests[0].args[1]).toMatchObject({
    text: 'File: a.ts\nLine: 1\nUser comment: "first"'
  })
  await act(async () => client.requests[0].resolve(ACCEPTED))
  expect(saved.map(sentIds)).toEqual([['first']])
})

it('gives a chat the note with its code once, though the answers were lost and it is sent again', async () => {
  const noted = { ...note('first'), selectedText: 'const rate = 1.19' }
  const { client, saved, sendToChat } = renderSendActions({ comments: [noted] })
  const sends = () => client.requests.filter(({ method }) => method === 'agentSession.send')
  const replies: Record<string, unknown> = {
    'agentSession.history': { ok: true, page: { fence: 3 } }
  }
  const sendNoted = async () => {
    const before = client.requests.length
    await act(async () => {
      void sendToChat('s1', [noted])
    })
    await act(async () =>
      client.requests
        .slice(before)
        .forEach(({ method, resolve }) => resolve(rpcSuccess('r', replies[method] ?? {})))
    )
  }
  await sendNoted()
  await act(async () => sends()[0].reject(markRpcDeliveryUnknown(new Error('Lost'))))
  await act(async () => sends()[1].reject(markRpcDeliveryUnknown(new Error('Lost'))))
  expect(sends()[0].args[1]).toMatchObject({
    envelope: { sessionId: 's1', expectedRuntimeFence: 3 },
    body: { blocks: [{ text: formatDiffComments([noted]) }] }
  })
  expect(saved).toEqual([])

  // The host refuses a known id that now asks to wait in the queue.
  replies['status.get'] = { capabilities: ['agent-session.queued-messages.v2'] }
  replies['agentSession.options'] = { steering: 'queue' }
  await sendNoted()
  expect(sends()).toHaveLength(3)
  expect(sends()[1].args[1]).toEqual(sends()[0].args[1])
  expect(sends()[2].args[1]).toEqual(sends()[0].args[1])

  await act(async () =>
    sends()[2].resolve(
      rpcSuccess('r', { ok: true, value: { clientMessageId: 'm', submission: {} } })
    )
  )
  expect(saved.map(sentIds)).toEqual([['first']])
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

it('keeps a corrected commit context unsent when the earlier delivery settles', async () => {
  const { client, saved, send, replace } = renderSendActions({ trackScreenState: true })
  const original = {
    ...note('first'),
    reviewedCommit: { commitOid: 'a'.repeat(40), parentOid: null }
  }
  const corrected = { ...original, reviewedCommit: undefined }
  await act(async () => replace([original]))
  await act(async () => {
    void send('t1', [original])
  })
  await act(async () => replace([corrected]))
  await act(async () => client.requests[0].resolve(ACCEPTED))
  expect(saved).toEqual([])

  await act(async () => {
    void send('t1', [corrected])
  })
  await act(async () => client.requests[1].resolve(ACCEPTED))
  expect(saved.map(sentIds)).toEqual([['first']])
})

it('keeps a note unsent when it was edited while its send was running', async () => {
  const { client, saved, send, edit } = renderSendActions()
  await act(async () => {
    void send('t1', [note('first'), note('second')])
  })
  await act(async () => edit('first', 'new text'))
  await act(async () => client.requests[0].resolve(ACCEPTED))
  expect(saved.map(sentIds)).toEqual([['second']])
})

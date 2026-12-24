// A commit whose reply was lost keeps its message until the commit shows up in the history.
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { resetDurableDraftFieldsForTests } from '../../drafts/durable-draft-fields'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { markRpcDeliveryUnknown } from '../../transport/rpc/rpc-delivery-ambiguity'

const connection = vi.hoisted((): { client: RpcClient | null } => ({ client: null }))
vi.mock('react-native', () => ({}))
vi.mock('expo-router', () => ({ useFocusEffect: () => {}, useRouter: () => ({}) }))
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({}) }))
vi.mock('../../transport/connection/host-client-hooks', () => ({ useForceReconnect: () => {} }))
vi.mock('../../worktree/execution-hosts/use-workspace-client', () => ({
  useWorkspaceClient: () => ({ client: connection.client, state: 'connected' })
}))
vi.mock('../../platform/haptics/haptics', () => ({
  triggerError: () => {},
  triggerSelection: () => {}
}))
vi.mock('../../platform/keyboard/keyboard-occlusion', () => ({ useKeyboardOcclusion: () => 0 }))
vi.mock('../panel/use-mobile-source-control-openers', () => ({
  useMobileSourceControlOpeners: () => ({})
}))
vi.mock('./use-mobile-commit-failure-recovery', () => ({
  useMobileCommitFailureRecovery: () => {}
}))

import { useMobileSourceControlState } from '../use-mobile-source-control-state'

const MESSAGE = 'fix: update readme'
const NOT_CONFIRMED = "Couldn't confirm the commit. Check Commits before trying again."

let commits: { id: string; parentIds: string[]; message: string }[]
let staged: string[]
let historyReadAt: string
let commitReply: () => ReturnType<typeof rpcSuccess>
let page: ReactTestRenderer
let state: ReturnType<typeof useMobileSourceControlState>

function land(message: string): void {
  commits = [{ id: `c${commits.length}`, parentIds: [commits[0]!.id], message }, ...commits]
}

function loseReply(): never {
  throw markRpcDeliveryUnknown(new Error('Connection interrupted'))
}

const fake = createFakeRpcClient()
const client: RpcClient = {
  ...fake,
  sendRequest: async (method) => {
    switch (method) {
      case 'git.status':
        return rpcSuccess('1', {
          entries: staged.map((path) => ({ path, status: 'modified', area: 'staged' })),
          branch: 'refs/heads/main',
          head: commits[0]!.id
        })
      case 'git.history':
        historyReadAt = commits[0]!.id
        return rpcSuccess('1', { items: commits })
      case 'git.commit':
        return commitReply()
      default:
        throw new Error(`no ${method}`)
    }
  }
}

function Page() {
  state = useMobileSourceControlState({ hostId: 'h', worktreeId: 'r::/w', name: 'w' })
  return null
}

async function eventually(check: () => void): Promise<void> {
  await vi.waitFor(async () => {
    await act(() => new Promise<void>((resolve) => setTimeout(resolve)))
    check()
  })
}

async function openPage(): Promise<void> {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  act(() => {
    page = create(
      <QueryClientProvider client={queryClient}>
        <Page />
      </QueryClientProvider>
    )
  })
  await eventually(() => expect(state.status?.head).toBe(commits[0]!.id))
}

async function commit(): Promise<void> {
  await act(async () => {
    state.setCommitMessage(MESSAGE)
  })
  await act(async () => {
    await state.commit()
  })
}

async function reconnect(): Promise<void> {
  fake.pushState('reconnecting')
  fake.pushState('connected')
  await eventually(() => expect(state.status?.head).toBe(commits[0]!.id))
}

const shown = () => ({
  message: state.commitMessage,
  error: state.actionError,
  failure: state.commitFailureRecovery?.error ?? null
})

beforeEach(async () => {
  connection.client = client
  commits = [{ id: 'c0', parentIds: [], message: 'init' }]
  staged = ['a.ts']
  await openPage()
})

afterEach(() => {
  act(() => page.unmount())
  resetDurableDraftFieldsForTests()
})

it('clears the message once the commit is in the history, under a newer commit too', async () => {
  commitReply = () => {
    land(MESSAGE)
    land('agent: other work')
    staged = []
    return loseReply()
  }
  await commit()
  await reconnect()
  await eventually(() => expect(shown()).toEqual({ message: '', error: null, failure: null }))
})

it('clears it when the page closed before the outcome was known', async () => {
  commitReply = () => {
    land(MESSAGE)
    return loseReply()
  }
  await commit()
  act(() => page.unmount())
  await openPage()
  await eventually(() => expect(shown()).toEqual({ message: '', error: null, failure: null }))
})

it('keeps the message, without calling it failed, while the commit is not there', async () => {
  commitReply = loseReply
  await commit()
  expect(shown()).toEqual({ message: MESSAGE, error: NOT_CONFIRMED, failure: null })
  land('agent: other work')
  await reconnect()
  await eventually(() => expect(historyReadAt).toBe('c1'))
  expect(shown()).toEqual({ message: MESSAGE, error: NOT_CONFIRMED, failure: null })
})

it('keeps a hook failure whose reply arrived', async () => {
  commitReply = () => rpcSuccess('1', { success: false, error: 'lint failed' })
  await commit()
  await reconnect()
  expect(shown()).toEqual({ message: MESSAGE, error: 'lint failed', failure: 'lint failed' })
})

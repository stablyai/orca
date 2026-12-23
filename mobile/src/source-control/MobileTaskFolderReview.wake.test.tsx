// A diff tap may start the member's stopped WSL distro for the read it causes; a re-tap that joins a
// still-running read must leave nothing behind for a later re-read to take (E9).
import { createElement, type ReactNode } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, it, vi } from 'vitest'
import { createFakeRpcClient } from '../mobile-web-shell/test-support/bridge-host-test-fakes'

const fake = vi.hoisted((): { client: unknown } => ({ client: null }))

vi.mock('react-native', () => ({
  ActivityIndicator: 'ActivityIndicator',
  ScrollView: 'ScrollView',
  Text: 'Text',
  View: 'View',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 }
}))
vi.mock('react-native-safe-area-context', () => ({
  SafeAreaView: ({ children }: { children?: ReactNode }) => children
}))
vi.mock('lucide-react-native', () => ({ GitBranch: 'GitBranch', FileText: 'FileText' }))
vi.mock('../components/list/ListGroup', () => ({
  ListGroup: ({ children }: { children?: ReactNode }) => children,
  ListRow: 'ListRow'
}))
vi.mock('../i18n/use-mobile-translation', () => ({
  useMobileTranslation: () => (_key: string, fallback: string) => fallback
}))
vi.mock('../navigation/workspace-route-handoff', () => ({
  useWorkspaceRouteHandoff: () => ({ back: () => {} })
}))
vi.mock('../navigation/workspace-execution-host', () => ({
  useWorkspaceExecutionHost: () => 'local'
}))
vi.mock('../worktree/execution-hosts/use-workspace-client', () => ({
  useWorkspaceClient: () => ({ client: fake.client, state: 'connected' })
}))
vi.mock('../theme/use-mobile-color-scheme', () => ({
  useMobileColors: () => new Proxy({}, { get: () => '#000' })
}))
vi.mock('./MobileSourceControlPanel', () => ({ MobileSourceControlPanel: () => null }))
vi.mock('./panel/MobileSourceControlHeader', () => ({ MobileSourceControlHeader: () => null }))

import { MobileTaskFolderReview } from './MobileTaskFolderReview'

const worktreeId = 'repo-1::/t/app'
let renderer: ReactTestRenderer | null = null

afterEach(() => {
  if (renderer) {
    act(() => renderer!.unmount())
    renderer = null
  }
})

const ok = (result: unknown) => ({ id: '1', ok: true as const, result, _meta: { runtimeId: 'r' } })
const repo = (rootPath: string, changes: string[]) => ({
  rootPath,
  displayName: rootPath,
  relativePath: rootPath,
  statusToken: 't',
  branch: 'main',
  changes: changes.map((path) => ({ path, staged: false, unstaged: true, untracked: false }))
})

it("leaves no wake for a later diff read when a tap joins a still-running read of another member's same path", async () => {
  const client = createFakeRpcClient()
  fake.client = client
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  await act(async () => {
    renderer = create(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(MobileTaskFolderReview, { hostId: 'h', worktreeId })
      )
    )
  })
  const answered = new Set<unknown>()
  const reply = async (method: string, result: unknown) => {
    const request = await vi.waitFor(() => {
      const found = client.requests.find((entry) => entry.method === method && !answered.has(entry))
      expect(found).toBeDefined()
      return found!
    })
    answered.add(request)
    await act(async () => request.resolve(ok(result)))
  }
  await reply('worktree.show', {
    worktree: {
      taskFolderRoot: '/t',
      path: '/t/app',
      taskFolderMembers: [
        { kind: 'git', checkoutPath: '/t/api' },
        { kind: 'git', checkoutPath: '/t/web' }
      ]
    }
  })
  await reply('git.taskFolderStatus', {
    repositories: [repo('/t/app', []), repo('/t/api', ['a.txt']), repo('/t/web', ['a.txt'])]
  })
  // The same path in two members: `member` picks which one's row to tap.
  const tap = async (member: number) => {
    const rows = await vi.waitFor(() => {
      const found = renderer!.root.findAllByProps({ title: 'a.txt' })
      expect(found).toHaveLength(2)
      return found
    })
    await act(async () => rows[member]!.props.onPress())
  }
  const diffs = () => client.requests.filter((entry) => entry.method === 'git.taskFolderMemberDiff')
  const wakes = () =>
    diffs().map((entry) => {
      const params = entry.args[1]
      return (
        typeof params === 'object' &&
        params !== null &&
        'wakeWslDistro' in params &&
        params.wakeWslDistro === true
      )
    })

  await tap(0)
  await tap(1)
  await tap(0)
  await vi.waitFor(() => expect(wakes()).toEqual([true, true]))

  await act(async () => diffs()[0]!.resolve(ok({ diff: '' })))
  await act(async () => void queryClient.refetchQueries({ type: 'active' }))
  await vi.waitFor(() => expect(diffs().length).toBe(3))
  expect(wakes()).toEqual([true, true, false])
})

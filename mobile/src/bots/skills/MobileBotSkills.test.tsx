import { createElement } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { MobileBotSkillsPage } from './MobileBotSkills'

vi.mock('react-native', () => ({
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) },
  Pressable: 'Pressable',
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Text: 'Text',
  TextInput: 'TextInput',
  View: 'View',
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios }
}))
vi.mock('react-native-safe-area-context', () => ({
  SafeAreaView: 'SafeAreaView',
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 0, left: 0 })
}))
vi.mock('lucide-react-native', () => ({
  Check: 'Check',
  ChevronLeft: 'ChevronLeft',
  ChevronRight: 'ChevronRight',
  Folder: 'Folder',
  Plus: 'Plus',
  Search: 'Search',
  Unlink: 'Unlink',
  X: 'X'
}))
vi.mock('../../components/list/SwipeRowActions', () => ({
  SwipeRowActions: ({
    children
  }: {
    children: (guardPress: (onPress: () => void) => () => void) => unknown
  }) => children((onPress) => onPress)
}))
vi.mock('../../components/controls/MobileSearchField', () => ({
  MobileSearchField: 'MobileSearchField'
}))
vi.mock('../../components/feedback/MobileStateView', () => ({
  MobileStateView: 'MobileStateView'
}))
vi.mock('../../components/nav-bar/SheetHeader', () => ({
  SheetHeader: 'SheetHeader'
}))
vi.mock('../../navigation/use-back-claim', () => ({
  useBackClaim: () => {}
}))

let tree: ReactTestRenderer | null = null

afterEach(() => {
  const shown = tree
  if (shown) {
    act(() => shown.unmount())
  }
  tree = null
})

function findRowByTitle(root: ReactTestInstance, title: string): ReactTestInstance {
  const matches = root.findAll((node) => node.props?.title === title)
  if (matches.length === 0) {
    throw new Error(`Row not found: ${title}`)
  }
  return matches[0]!
}

it('marks a missing linked project as no longer in Orca in the mobile picker and disables it once unlinked', async () => {
  const save = vi.fn(async () => true)
  const client: RpcClient = {
    sendRequest: async (method, params) => {
      if (method === 'repo.list') {
        return {
          id: 'req-repos',
          ok: true as const,
          result: {
            repos: [{ id: 'linux-ok', displayName: 'linux-project', path: '/srv/linux-project' }]
          }
        }
      }
      if (method === 'bots.skillProjects.scan') {
        const rawIds =
          typeof params === 'object' && params !== null && 'repoIds' in params
            ? params.repoIds
            : undefined
        const repoIds = Array.isArray(rawIds)
          ? rawIds.filter((id): id is string => typeof id === 'string')
          : []
        return {
          id: 'req-scan',
          ok: true as const,
          result: {
            projects: repoIds.map((repoId) =>
              repoId === 'linux-ok'
                ? { repoId, name: 'linux-project', status: 'local', skillsDir: null, skills: [] }
                : { repoId, name: repoId, status: 'missing', skillsDir: null, skills: [] }
            )
          }
        }
      }
      return { id: 'req-other', ok: true as const, result: {} }
    },
    subscribe: () => () => {},
    getState: () => 'connected',
    getReconnectAttempt: () => 0,
    getLastConnectedAt: () => 0,
    updateTerminalSubscriptionViewport: () => {},
    onStateChange: () => () => {},
    notifyForeground: () => {},
    close: () => {}
  }

  await act(async () => {
    tree = create(
      createElement(MobileBotSkillsPage, {
        client,
        reads: 0,
        online: true,
        hostName: 'Linux server',
        bot: {
          id: 'bot-1',
          name: 'Atlas',
          agent: 'claude',
          skillProjects: ['foreign-uuid']
        },
        scan: {
          projects: [
            {
              repoId: 'foreign-uuid',
              name: 'foreign-uuid',
              status: 'missing',
              skillsDir: null,
              skills: []
            }
          ]
        },
        banner: null,
        save,
        onBack: () => {}
      })
    )
  })

  await act(async () => {
    findRowByTitle(tree!.root, 'Link a project').props.onPress()
  })
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })

  const missingRow = findRowByTitle(tree!.root, 'foreign-uuid')
  expect(missingRow.props.value).toBe('No longer in Orca')
  expect(missingRow.props.selected).toBe(true)
  expect(missingRow.props.disabled).toBe(false)

  await act(async () => {
    missingRow.props.onPress()
  })

  expect(save).toHaveBeenCalledWith([])
  const unlinkedRow = findRowByTitle(tree!.root, 'foreign-uuid')
  expect(unlinkedRow.props.selected).toBe(false)
  expect(unlinkedRow.props.disabled).toBe(true)
})

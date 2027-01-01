// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { createElement } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import type { LinearIssue } from '#shared/linear/issue-types'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { TaskSourceContext } from '#shared/work-items/task-source-context'
import { markRuntimeEnvironmentCompatible } from '@/runtime/rpc/compatibility/runtime-compatibility-cache'
import { useWorktreeCardSecondaryDetails } from '@/components/sidebar/workspace-card/details/use-worktree-card-secondary-details'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import TaskPage from './TaskPage'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const issue = (id: string): LinearIssue => ({
  id,
  workspaceId: 'acme',
  identifier: id,
  title: id,
  url: `https://linear.app/acme/issue/${id}`,
  state: { name: 'Todo', type: 'unstarted', color: '#999999' },
  team: { id: 't', name: 'Eng', key: 'ENG' },
  labels: [],
  labelIds: [],
  priority: 0,
  updatedAt: '2026-12-31T00:00:00Z',
  ...(id === 'parent'
    ? { subIssues: [{ id: 'child', identifier: 'child', title: 'child', url: '' }] }
    : {})
})
const status = {
  connected: true,
  viewer: null,
  workspaces: [
    { id: 'acme', organizationId: 'acme', organizationName: 'Acme', displayName: 'A', email: null }
  ],
  selectedWorkspaceId: 'acme'
}

// Both hosts are in one Linear workspace as two people, so a save through the other host succeeds as the wrong person.
it("keeps a server issue's own account from its card to a sub-issue and a new workspace", async () => {
  const saves: string[] = []
  const listed = new Set<string>()
  const answer = (host: string, method: string, args: { id: string }) => {
    if (/^(list|search)Issues$/.test(method)) {
      listed.add(host)
    }
    if (method === 'updateIssue') {
      saves.push(`${host} ${args.id}`)
      return { ok: true }
    }
    if (method === 'getIssue') {
      return issue(args.id)
    }
    return method === 'status' ? status : method === 'listIssues' ? { items: [] } : []
  }
  const group = (reply: (method: string, args: never) => unknown) =>
    new Proxy(
      {},
      {
        get: (_, method: string) =>
          method.startsWith('on') ? () => () => {} : async (args: never) => reply(method, args)
      }
    )
  const linear = group((method, args) => answer('this computer', method, args))
  const servers = group((method, call: { method: string; params: { id: string } }) =>
    method === 'call'
      ? {
          ok: true,
          result: answer('server', call.method.replace('linear.', ''), call.params),
          _meta: { runtimeId: 'rt' }
        }
      : undefined
  )
  const rest = group(() => ({}))
  vi.stubGlobal(
    'api',
    new Proxy(
      {},
      {
        get: (_, name) =>
          name === 'linear' ? linear : name === 'runtimeEnvironments' ? servers : rest
      }
    )
  )
  markRuntimeEnvironmentCompatible('server')
  useAppStore.setState({
    settings: { ...getDefaultSettings('/home/me'), visibleTaskProviders: ['linear'] },
    persistedUIReady: true,
    taskResumeState: { linearQuery: 'private project' }
  })
  await useAppStore.getState().checkLinearConnection()
  const recorded: TaskSourceContext = {
    kind: 'task-source',
    provider: 'linear',
    projectId: 'p',
    hostId: 'runtime:server'
  }
  const Card = ({ worktree }: { worktree: object }) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: opening the issue reads only these fields.
    const { handleOpenLinearIssueInOrca } = useWorktreeCardSecondaryDetails({
      worktree: { id: 'w', linkedLinearIssue: 'parent', ...worktree },
      linearIssue: issue('parent'),
      workspacePorts: [],
      cardDetails: {},
      openTaskPage: useAppStore.getState().openTaskPage
    } as never)
    return createElement('button', { onClick: handleOpenLinearIssueInOrca }, 'Open in Orca')
  }
  const card = render(
    createElement(Card, {
      worktree: { hostId: 'runtime:server', linkedTaskSourceContext: recorded }
    })
  )
  fireEvent.click(screen.getByText('Open in Orca'))
  render(createElement(TooltipProvider, null, createElement(TaskPage)))
  const saveTitle = async (id: string) => {
    const title = await waitFor(() => {
      const field = screen.getByLabelText<HTMLTextAreaElement>('Issue title')
      expect(field.value).toBe(id)
      return field
    })
    fireEvent.change(title, { target: { value: `${id}, edited` } })
    fireEvent.blur(title)
  }

  await saveTitle('parent')
  await waitFor(() => expect(saves).toHaveLength(1))
  fireEvent.click(screen.getByRole('button', { name: /^child/ }))
  await saveTitle('child')
  await waitFor(() => expect(saves).toEqual(['server parent', 'server child']))
  fireEvent.click(screen.getAllByRole('button', { name: /Start workspace/ })[0])
  expect(useAppStore.getState().modalData).toMatchObject({
    taskSourceContext: { hostId: 'runtime:server' }
  })

  // The saved search is this computer's own: another person's server must not get its text.
  expect([...listed]).toEqual(['this computer'])

  // A server's window records its own account as `local`; its SSH project keeps an `ssh:` host here.
  card.rerender(
    createElement(Card, {
      worktree: {
        hostId: 'ssh:box',
        runtimeOwnerEnvironmentId: 'server',
        linkedTaskSourceContext: { ...recorded, hostId: 'local' }
      }
    })
  )
  fireEvent.click(screen.getByText('Open in Orca'))
  expect(useAppStore.getState().taskPageData.openLinearSourceContext).toBeUndefined()
})

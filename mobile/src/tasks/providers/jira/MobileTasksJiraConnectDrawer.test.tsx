import { createElement, type ReactNode } from 'react'
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderMobileTasksJiraConnectDrawer } from './MobileTasksJiraConnectDrawer'
import { renderMobileTasksListSurface } from '../../task-list/mobile-tasks-list-surface'
import type { useMobileJiraSetup } from './use-mobile-jira-setup'

vi.mock('react-native', () => ({
  View: ({ children }: { children: ReactNode }) => createElement('View', null, children),
  StyleSheet: { create: (styles: unknown) => styles, hairlineWidth: 1 },
  Platform: { OS: 'ios', select: (o: Record<string, unknown>) => o.ios },
  useColorScheme: () => 'dark',
  Appearance: { getColorScheme: () => 'dark', addChangeListener: () => ({ remove: () => {} }) }
}))
vi.mock('../../../components/bottom-drawer/BottomDrawer', () => ({
  BottomDrawer: ({ visible, children }: { visible: boolean; children: ReactNode }) =>
    createElement('BottomDrawer', { visible }, visible ? children : null)
}))
vi.mock('../../../components/composer-input/TextField', () => ({
  TextField: (props: Record<string, unknown>) => createElement('TextField', props)
}))
vi.mock('../../../components/list/ListGroup', () => ({
  ListGroup: ({ children }: { children: ReactNode }) => createElement('ListGroup', null, children),
  ListRow: (props: Record<string, unknown>) => createElement('ListRow', props)
}))
vi.mock('../../../components/nav-bar/SheetHeader', () => ({
  SheetHeader: (props: Record<string, unknown>) => createElement('SheetHeader', props)
}))
vi.mock('../../../components/feedback/MobileStateView', () => ({
  MobileStateView: (props: Record<string, unknown>) => createElement('MobileStateView', props)
}))
vi.mock('../../../settings/settings-screen-frame', () => ({
  SettingsNote: ({ children, error }: { children: ReactNode; error?: boolean }) =>
    createElement('SettingsNote', { error }, children),
  SettingsSection: ({ children }: { children: ReactNode }) =>
    createElement('SettingsSection', null, children)
}))
vi.mock('../../../platform/external-links/external-link', () => ({
  openExternalLink: vi.fn()
}))
// The list screen's other surfaces are out of scope here and pull in native animation modules.
vi.mock('../../../components/icons/TaskProviderLogo', () => ({ TaskProviderLogo: () => null }))
vi.mock('../../project-board/mobile-tasks-github-project-list', () => ({
  renderMobileTasksGitHubProjectList: () => null
}))
vi.mock('../linear/mobile-tasks-linear-list', () => ({ renderMobileTasksLinearList: () => null }))
vi.mock('../../task-list/mobile-tasks-provider-item-list', () => ({
  renderMobileTasksProviderItemList: () => null
}))
vi.mock('../JiraConnectPrompt', () => ({ JiraConnectPrompt: () => null }))
vi.mock('../../task-list/mobile-tasks-list-state', () => ({
  renderMobileTasksSupportState: () => null
}))

type Setup = ReturnType<typeof useMobileJiraSetup>
const destination = {
  executionHost: 'runtime:fixture-server' as const,
  source: { runtimeId: 'fixture-runtime', sourceId: 'fixture-installation' },
  label: 'Fixture build box',
  flowId: '03000000-0000-4000-8000-000000000001'
}
const attempt = (outcome: 'unknown' | 'connected', label = destination.label) => ({
  installationId: 'fixture-first-hop',
  destination: { ...destination, label },
  outcome
})

function setup(overrides: Partial<Setup>): Setup {
  return {
    view: { kind: 'closed' },
    draft: { siteUrl: '', email: '', apiToken: '' },
    unresolved: undefined,
    hostName: 'Fixture desk',
    status: 'idle',
    warnBeforeStartingOver: false,
    open: vi.fn(),
    close: vi.fn(),
    edit: vi.fn(),
    submit: vi.fn(async () => {}),
    check: vi.fn(async () => {}),
    done: vi.fn(() => true),
    startNew: vi.fn(),
    ...overrides
  }
}

let tree: ReactTestRenderer | null = null
afterEach(() => {
  const shown = tree
  tree = null
  if (shown) {
    act(() => shown.unmount())
  }
})

// The mocked primitives render as host elements named after the component.
function byType(root: ReactTestInstance, type: string): ReactTestInstance[] {
  return root.findAll((node) => node.type === type)
}

function render(jiraSetup: Setup, refreshJiraConnection = vi.fn(async () => {})) {
  act(() => {
    tree = create(renderMobileTasksJiraConnectDrawer({ jiraSetup, refreshJiraConnection }))
  })
  const root = tree!.root
  const notes = byType(root, 'SettingsNote')
  return {
    notes: notes.map((note) => ({
      text: [note.props.children].flat().join(''),
      error: Boolean(note.props.error)
    })),
    rows: byType(root, 'ListRow').map((row) => row.props),
    header: byType(root, 'SheetHeader')[0].props,
    refreshJiraConnection
  }
}

describe('Jira setup drawer copy', () => {
  it('offers no status check once the connection is confirmed', () => {
    const shown = render(setup({ view: { kind: 'attempt', attempt: attempt('connected') } }))
    expect(shown.notes).toEqual([{ text: 'Jira connected on Fixture build box.', error: false }])
    expect(shown.rows).toEqual([])
    expect(shown.header.leading.label).toBe('Close')
  })

  it('shows no check result before a check ran', () => {
    const shown = render(setup({ view: { kind: 'attempt', attempt: attempt('unknown') } }))
    expect(shown.notes.map(({ text }) => text)).toEqual([
      'Orca couldn’t confirm whether Jira connected on Fixture build box.'
    ])
    expect(shown.rows.map(({ title }) => title)).toEqual([
      'Check connection status',
      'Start new setup'
    ])
  })

  it('names the computer in check results and offers Done after a found connection', () => {
    const jiraSetup = setup({
      view: { kind: 'attempt', attempt: attempt('unknown') },
      status: 'present'
    })
    const shown = render(jiraSetup)
    expect(shown.notes[1]).toEqual({
      text: 'Fixture build box has a Jira connection.',
      error: false
    })
    expect(shown.rows.map(({ title }) => title)).toEqual(['Done', 'Start new setup'])
    act(() => shown.rows[0].onPress())
    expect(jiraSetup.done).toHaveBeenCalledOnce()
    expect(shown.refreshJiraConnection).toHaveBeenCalledOnce()

    const absent = render(
      setup({ view: { kind: 'attempt', attempt: attempt('unknown') }, status: 'absent' })
    )
    expect(absent.notes[1].text).toBe('No Jira connection on Fixture build box.')
    expect(absent.rows[0].title).toBe('Check connection status')
  })

  it('gives unreachable, unreadable, and changed checks their own lines', () => {
    const lines = (['unreachable', 'unreadable', 'changed'] as const).map(
      (status) =>
        render(setup({ view: { kind: 'attempt', attempt: attempt('unknown') }, status })).notes[1]
    )
    expect(lines).toEqual([
      { text: 'Couldn’t reach Fixture build box. Reconnect to it and try again.', error: true },
      { text: 'Jira is saved on Fixture build box but can’t be read.', error: true },
      {
        text: 'Jira setup now goes to a different computer. Check Jira on Fixture build box directly.',
        error: true
      }
    ])
  })

  it('shows only the recovery line for a refusal before the form opened', () => {
    const shown = render(
      setup({
        view: {
          kind: 'refused',
          outcome: { kind: 'nothing-sent', reason: 'jira_setup_no_relay' }
        }
      })
    )
    expect(shown.notes).toEqual([
      { text: 'Fixture desk can’t reach the selected server.', error: false }
    ])
    expect(shown.rows).toEqual([])
    expect(shown.header.leading.label).toBe('Close')
  })

  it('says the connection was lost after the form opened', () => {
    const shown = render(
      setup({
        view: {
          kind: 'refused',
          outcome: { kind: 'nothing-sent', reason: 'jira_setup_connection_lost' },
          destination
        }
      })
    )
    expect(shown.notes).toEqual([
      { text: 'Nothing was sent.', error: true },
      { text: 'Connection lost. Reconnect to Fixture build box, then reopen setup.', error: false }
    ])
    expect(shown.rows.map(({ title }) => title)).toEqual(['Reopen setup'])
    expect(shown.header.leading.label).toBe('Close')
  })

  it('falls back to the phone’s name, then a translated placeholder, for an unnamed host', () => {
    expect(
      render(
        setup({
          view: { kind: 'form', destination: { ...destination, label: '' }, stage: 'editing' }
        })
      ).notes[0].text
    ).toBe('Stored on Unnamed computer')
    expect(
      render(
        setup({
          hostName: '',
          view: {
            kind: 'refused',
            outcome: { kind: 'nothing-sent', reason: 'jira_setup_no_relay' }
          }
        })
      ).notes[0].text
    ).toBe('Unnamed computer can’t reach the selected server.')
  })
})

describe('Jira list screen for an unconfirmed attempt', () => {
  it('titles the state apart from its action', () => {
    const jiraSetup = setup({ unresolved: attempt('unknown') })
    const t = (_key: string, fallback: string, options?: Record<string, unknown>) =>
      fallback.replace('{{computer}}', String(options?.computer ?? ''))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the unconfirmed-attempt branch reads only t, provider and jiraSetup from the model.
    const model = { t, provider: 'jira', jiraSetup } as unknown as Parameters<
      typeof renderMobileTasksListSurface
    >[0]
    act(() => {
      tree = create(renderMobileTasksListSurface(model, 'dark', 0))
    })
    const state = byType(tree!.root, 'MobileStateView')[0].props
    expect(state.title).toBe('Jira setup unconfirmed')
    expect(state.message).toBe('Couldn’t confirm Jira on Fixture build box.')
    expect(state.action.label).toBe('Review Jira setup')
  })
})

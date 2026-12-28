// @vitest-environment happy-dom
import { createElement, isValidElement, type ComponentProps, type ReactNode } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { getRepoRowIdentity } from '@/store/repos/repo-host-identity'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type { ProjectHostSetup } from '#shared/project/project-types'
import type { Repo } from '#shared/repository/repo-types'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import NewWorkspaceComposerCard from '../new-workspace/composer/NewWorkspaceComposerCard'
import { NewWorkspaceComposerBody } from './NewWorkspaceComposerBody'
import { withoutProject } from './start-page-resume'

type Card = ComponentProps<typeof NewWorkspaceComposerCard>
type PrBase = { baseBranch: string; compareBaseRef?: string }

const project = (id: string, over: Partial<Repo> = {}): Repo => ({
  id,
  path: `/work/${id}`,
  displayName: id,
  badgeColor: '#000',
  addedAt: 0,
  kind: 'git',
  ...over
})
const pullRequest: GitHubWorkItem = {
  id: 'pr:7',
  type: 'pr',
  number: 7,
  title: 'Fix the cart',
  state: 'open',
  url: 'https://github.com/acme/shop/pull/7',
  labels: [],
  updatedAt: '2026-01-01T00:00:00Z',
  author: null,
  repoId: 'shop',
  branchName: 'fix-cart',
  baseRefName: 'main'
}
const initial = useAppStore.getState()
const store = () => useAppStore.getState()
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

let lookups: { answer: (base: PrBase) => void; fail: () => void }[]

function silentHost(): unknown {
  return new Proxy(() => new Promise(() => {}), {
    get: (_target, key) =>
      key === 'then' ? undefined : String(key).startsWith('on') ? () => () => {} : silentHost()
  })
}

function openForm(): { card: () => Card; close: () => void } {
  let card: Card | undefined
  const { unmount } = render(
    createElement(NewWorkspaceComposerBody, {
      modalData: store().modalData,
      onClose: () => store().closeModal(),
      isSubmissionCancelled: () => false,
      renderPage: (form: ReactNode) => {
        const parts = isValidElement<{ children: ReactNode[] }>(form) ? form.props.children : []
        card = parts.find(
          (part): part is React.ReactElement<Card> =>
            isValidElement(part) && part.type === NewWorkspaceComposerCard
        )?.props
        return null
      }
    })
  )
  return { card: () => card!, close: unmount }
}

/** Presses Create, lets the form close, fails the create and opens the form its error offers. */
async function reopenAfterFailedCreate(form: ReturnType<typeof openForm>, beforeReopen = () => {}) {
  act(() => form.card().onCreate())
  await pass(2000)
  form.close()
  const reported = vi.mocked(toast.error).mock.calls.length
  lookups.splice(0).forEach(({ fail }) => fail())
  await pass(10)
  const reopen = vi
    .mocked(toast.error)
    .mock.calls.slice(reported)
    .map(([, options]) => options?.action)
    .find((action) => action && typeof action === 'object' && 'onClick' in action)
  beforeReopen()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: found by its onClick above; the event is unused.
  act(() => (reopen as unknown as { onClick: () => void }).onClick())
  const reopened = openForm()
  await pass(10)
  return reopened
}

const requests = () =>
  Object.values(store().pendingWorktreeCreations).map(({ request }) => ({
    repoId: request.repoId,
    linkedPR: request.linkedPR,
    baseBranch: request.baseBranch,
    note: request.note
  }))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.spyOn(toast, 'error').mockReturnValue('')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  lookups = []
  const resolvePrBase = () =>
    new Promise<PrBase>((answer, reject) =>
      lookups.push({ answer, fail: () => reject(new Error('GitHub timed out')) })
    )
  Object.assign(window, {
    api: new Proxy(
      {},
      {
        get: (_known, key) =>
          key === 'preflight'
            ? new Proxy({}, { get: () => async () => ['claude', 'codex'] })
            : key === 'worktrees'
              ? new Proxy(
                  {},
                  {
                    get: (_api, method) =>
                      method === 'resolvePrBase' ? resolvePrBase : silentHost()
                  }
                )
              : silentHost()
      }
    )
  })
  useAppStore.setState({ ...initial, repos: [project('shop'), project('other')] }, true)
  store().openModal('new-workspace-composer', { initialRepoId: 'shop' })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('creates from the pull request, with its note, after Reopen', async () => {
  const form = openForm()
  await pass(10)
  act(() => form.card().onQuickAgentChange(null))
  act(() => form.card().onSmartGitHubItemSelect(pullRequest))
  act(() => form.card().onNoteChange('mind the totals'))
  const reopened = await reopenAfterFailedCreate(form)
  // Only Create may ask again: an answer to a lookup on open would replace what was restored.
  expect(lookups).toHaveLength(0)
  expect(reopened.card()).toMatchObject({ note: 'mind the totals', linkedWorkItem: { number: 7 } })

  act(() => reopened.card().onCreate())
  await pass(10)
  lookups.shift()!.answer({ baseBranch: 'refs/pull/7/head' })
  await pass(100)
  expect(requests()).toEqual([
    { repoId: 'shop', linkedPR: 7, baseBranch: 'refs/pull/7/head', note: 'mind the totals' }
  ])
})

it('takes no branch along when its project is gone by the time of Reopen', async () => {
  const form = openForm()
  await pass(10)
  act(() => form.card().onQuickAgentChange(null))
  act(() => form.card().onSmartGitHubItemSelect(pullRequest))
  await pass(10)
  act(() => form.card().onNoteChange('mind the totals'))
  const reopened = await reopenAfterFailedCreate(form, () =>
    useAppStore.setState({ repos: [project('other')] })
  )
  expect(reopened.card()).toMatchObject({
    repoId: 'other',
    note: 'mind the totals',
    linkedWorkItem: null
  })
  expect(reopened.card().baseBranch).toBeUndefined()
})

it('keeps the branch of a Linear link that outlives its project', async () => {
  useAppStore.setState({ repos: [project('other')] })
  store().openModal(
    'new-workspace-composer',
    withoutProject({
      initialRepoId: 'shop',
      linkedWorkItem: {
        provider: 'linear',
        type: 'issue',
        number: 0,
        title: 'Dark mode',
        url: 'https://linear.app/acme/issue/ENG-12/dark-mode',
        linearIdentifier: 'ENG-12',
        linearBranchName: 'demo/eng-12'
      },
      resumed: { places: {}, command: '', projectless: false, choices: { note: 'mind the totals' } }
    })
  )
  const form = openForm()
  await pass(10)
  expect(form.card()).toMatchObject({
    repoId: 'other',
    note: 'mind the totals',
    branchNameOverride: 'demo/eng-12'
  })
})

it('keeps a Run answer for the copy it was given on, not for the same project elsewhere', async () => {
  const askEachTime: Partial<Repo> = {
    hookSettings: {
      mode: 'override',
      setupRunPolicy: 'ask',
      scripts: { setup: 'make', archive: '' }
    }
  }
  const here = project('shop', { ...askEachTime, executionHostId: 'local' })
  const box = project('shop', { ...askEachTime, executionHostId: 'ssh:box', connectionId: 'box' })
  const setup = (repo: Repo): ProjectHostSetup => ({
    id: `setup-${repo.executionHostId}`,
    projectId: 'p',
    repoId: 'shop',
    hostId: getRepoExecutionHostId(repo),
    path: repo.path,
    displayName: 'shop',
    setupState: 'ready',
    setupMethod: 'legacy-repo',
    createdAt: 0,
    updatedAt: 0
  })
  useAppStore.setState({
    repos: [here, box],
    projects: [
      {
        id: 'p',
        displayName: 'shop',
        badgeColor: '#000',
        sourceRepoIds: ['shop'],
        createdAt: 0,
        updatedAt: 0
      }
    ],
    projectHostSetups: [setup(here), setup(box)],
    sshTargetLabels: new Map([['box', 'box']])
  })
  const target = { projectId: 'p', hostId: 'local', projectHostSetupId: 'setup-local' } as const
  const opening = { initialRepoId: 'shop', initialWorkspaceTarget: target }
  store().openModal('new-workspace-composer', opening)
  const form = openForm()
  await pass(10)
  act(() => form.card().onQuickAgentChange(null))
  act(() => form.card().onSmartGitHubItemSelect(pullRequest))
  act(() => form.card().onSetupDecisionChange('run'))
  const reopened = await reopenAfterFailedCreate(form)
  expect(reopened.card().setupDecision).toBe('run')

  act(() => reopened.card().onProjectHostSetupChange?.('setup-ssh:box'))
  await pass(10)
  expect(reopened.card()).toMatchObject({
    selectedRepoExecutionHostId: 'ssh:box',
    setupDecision: null
  })
  reopened.close()

  // A draft from before answers knew their copy names at most its host.
  const oldDraft = {
    initialRepoId: 'shop',
    resumed: {
      places: {},
      command: '',
      projectless: false,
      choices: { setupDecision: 'run' as const }
    }
  }
  store().openModal('new-workspace-composer', { ...oldDraft, initialWorkspaceTarget: target })
  const named = openForm()
  await pass(10)
  expect(named.card().setupDecision).toBe('run')
  act(() => named.card().onProjectHostSetupChange?.('setup-ssh:box'))
  await pass(10)
  expect(named.card().setupDecision).toBeNull()
  named.close()

  store().openModal('new-workspace-composer', oldDraft)
  const ambiguous = openForm()
  await pass(10)
  expect(ambiguous.card().selectedRepoExecutionHostId).toBeTruthy()
  expect(ambiguous.card().setupDecision).toBeNull()
})

it('keeps an answer for one of two copies that differ only by SSH connection', async () => {
  const [selected, twin] = ['one', 'two'].map((connectionId) =>
    project('shop', { executionHostId: 'local', connectionId })
  )
  useAppStore.setState({ repos: [selected!, twin!] })
  for (const [copy, decision] of [
    [selected!, 'skip'],
    [twin!, null]
  ] as const) {
    store().openModal('new-workspace-composer', {
      initialRepoId: 'shop',
      resumed: {
        places: {},
        command: '',
        projectless: false,
        choices: { setupDecision: 'skip', setupDecisionRow: getRepoRowIdentity(copy) }
      }
    })
    const form = openForm()
    await pass(10)
    expect(form.card().setupDecision).toBe(decision)
    form.close()
  }
})

it('takes typed text as a branch name after Reopen only until another mode is chosen', async () => {
  const form = openForm()
  await pass(10)
  act(() => form.card().onQuickAgentChange(null))
  act(() => form.card().onSmartGitHubItemSelect(pullRequest))
  act(() => form.card().onSmartNameModeChange?.('branches'))
  const reopened = await reopenAfterFailedCreate(form)
  expect(reopened.card().smartNameMode).toBe('branches')
  act(() => reopened.card().onClearSmartNameSelection())
  act(() => reopened.card().onNameValueChange('UI/UX polish'))
  act(() => reopened.card().onSmartNameModeChange?.('text'))
  act(() => reopened.card().onCreate())
  await pass(100)
  const [created] = Object.values(store().pendingWorktreeCreations)
  expect(created?.request.name).toBe('UI/UX polish')
  expect(created?.request.branchNameOverride).toBeUndefined()
})

it("starts a fallback agent after Reopen without the disabled agent's arguments", async () => {
  useAppStore.setState({ settings: { ...getDefaultSettings('/home'), defaultTuiAgent: 'codex' } })
  const form = openForm()
  await pass(50)
  act(() => form.card().onSmartGitHubItemSelect(pullRequest))
  act(() =>
    form.card().onQuickAgentChange('claude', 'terminal', {
      agent: 'claude',
      surface: 'terminal',
      choices: { options: {} },
      arguments: '--for-claude-only'
    })
  )
  await pass(50)
  expect(form.card().quickAgent).toBe('claude')
  useAppStore.setState({
    settings: {
      ...getDefaultSettings('/home'),
      defaultTuiAgent: 'codex',
      disabledTuiAgents: ['claude']
    }
  })
  await pass(50)
  const reopened = await reopenAfterFailedCreate(form)
  await pass(50)
  act(() => reopened.card().onCreate())
  await pass(10)
  lookups.shift()!.answer({ baseBranch: 'refs/pull/7/head' })
  await pass(100)
  const [created] = Object.values(store().pendingWorktreeCreations)
  expect(created?.request.agent).toBe('codex')
  expect(JSON.stringify(created?.request)).not.toContain('--for-claude-only')
})

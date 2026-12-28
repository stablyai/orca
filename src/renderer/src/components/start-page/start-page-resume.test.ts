// @vitest-environment happy-dom
import { createElement, isValidElement, type ComponentProps, type ReactNode } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
// Loaded up front: the first save would otherwise wait for this chunk.
import '@/store/repos/repo-deferred-actions'
import { getRepoRowIdentity } from '@/store/repos/repo-host-identity'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type { ProjectHostSetup } from '#shared/project/project-types'
import type { Repo } from '#shared/repository/repo-types'
import type { GitLabWorkItem } from '#shared/gitlab/gitlab-types'
import type { GitLabMrStartPoint } from '#shared/worktree/types'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import NewWorkspaceComposerCard from '../new-workspace/composer/NewWorkspaceComposerCard'
import { NewWorkspaceComposerBody } from './NewWorkspaceComposerBody'
import { withoutProject } from './start-page-resume'

type Card = ComponentProps<typeof NewWorkspaceComposerCard>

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
const mergeRequest: GitLabWorkItem = {
  id: 'mr:9',
  type: 'mr',
  number: 9,
  title: 'Sort the cart',
  state: 'opened',
  url: 'https://gitlab.com/acme/shop/-/merge_requests/9',
  labels: [],
  updatedAt: '2026-01-01T00:00:00Z',
  author: null,
  repoId: 'shop'
}
const initial = useAppStore.getState()
const store = () => useAppStore.getState()
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

/** Review lookups and project saves the host has not answered yet. */
let lookups: { answer: (base: GitLabMrStartPoint) => void; fail: () => void }[]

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
  // A failed merge request lookup lets Create go on to the save.
  while (lookups.length > 0) {
    lookups.splice(0).forEach(({ fail }) => fail())
    await pass(10)
  }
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

const onThisComputer = {
  initialRepoId: 'shop',
  initialWorkspaceTarget: { projectId: 'p', hostId: 'local', projectHostSetupId: 'setup-local' }
} as const

/** One project on this computer and on an SSH host, under the same repo ID. */
function addTwinCopies(over: Partial<Repo> = {}): void {
  const here = project('shop', { ...over, executionHostId: 'local' })
  const box = project('shop', { ...over, executionHostId: 'ssh:box', connectionId: 'box' })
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
    sshTargetLabels: new Map([['box', 'box']]),
    sshConnectionStates: new Map([
      ['box', { targetId: 'box', status: 'connected', error: null, reconnectAttempt: 0 }]
    ])
  })
}

const requests = () =>
  Object.values(store().pendingWorktreeCreations).map(({ request }) => ({
    repoId: request.repoId,
    linkedPR: request.linkedPR,
    baseBranch: request.baseBranch,
    note: request.note
  }))

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.spyOn(toast, 'error').mockReturnValue('')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  lookups = []
  const pending = () =>
    new Promise<GitLabMrStartPoint>((answer, reject) =>
      lookups.push({ answer, fail: () => reject(new Error('timed out')) })
    )
  const answering = (...methods: string[]) =>
    new Proxy(
      {},
      { get: (_, method) => (methods.includes(String(method)) ? pending : silentHost()) }
    )
  Object.assign(window, {
    api: new Proxy(
      {},
      {
        get: (_known, key) =>
          key === 'preflight'
            ? new Proxy({}, { get: () => async () => ['claude', 'codex'] })
            : key === 'worktrees'
              ? answering('resolvePrBase', 'resolveMrBase')
              : key === 'repos'
                ? answering('update')
                : key === 'gh'
                  ? new Proxy({}, { get: () => async () => pullRequest })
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
  addTwinCopies(askEachTime)
  store().openModal('new-workspace-composer', onThisComputer)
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
  store().openModal('new-workspace-composer', { ...oldDraft, ...onThisComputer })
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

it('drops what a merge request lookup found on one host when another host is picked', async () => {
  addTwinCopies()
  store().openModal('new-workspace-composer', onThisComputer)
  const form = openForm()
  await pass(10)
  act(() => form.card().onQuickAgentChange(null))
  act(() => form.card().onSmartGitLabItemSelect(mergeRequest))
  lookups.shift()!.answer({
    baseBranch: 'upstream/topic',
    compareBaseRef: 'refs/remotes/upstream/main',
    branchNameOverride: 'topic',
    pushTarget: { remoteName: 'upstream', branchName: 'topic' }
  })
  await pass(10)
  // The save that fails after the dialog closed.
  act(() => form.card().onSetupAgentStartupPolicyChange('wait-for-setup'))
  const reopened = await reopenAfterFailedCreate(form)
  expect(reopened.card()).toMatchObject({
    baseBranch: 'upstream/topic',
    branchNameOverride: 'topic'
  })
  act(() => reopened.card().onProjectHostSetupChange?.('setup-local'))
  expect(reopened.card().baseBranch).toBe('upstream/topic')

  act(() => reopened.card().onProjectHostSetupChange?.('setup-ssh:box'))
  await pass(10)
  expect(reopened.card()).toMatchObject({ linkedWorkItem: { number: 9 }, baseBranch: undefined })
  // Never the default branch under the merge request's name: Create stops, and a retry asks again.
  for (let attempt = 0; attempt < 2; attempt++) {
    act(() => reopened.card().onCreate())
    await pass(10)
    lookups.shift()!.fail()
    await pass(100)
    expect(reopened.card()).toMatchObject({
      creating: false,
      createError: { message: 'timed out' }
    })
    expect(requests()).toEqual([])
  }
  // A form reopened without a checkout stops too.
  const reopenedAgain = await reopenAfterFailedCreate(reopened)
  act(() => reopenedAgain.card().onCreate())
  await pass(10)
  lookups.shift()!.fail()
  await pass(100)
  expect(requests()).toEqual([])

  act(() => reopenedAgain.card().onCreate())
  await pass(10)
  lookups.shift()!.answer({ baseBranch: 'origin/topic', branchNameOverride: 'topic' })
  await pass(100)
  const [created] = Object.values(store().pendingWorktreeCreations)
  expect(created?.request).toMatchObject({
    workspaceRunContext: { hostId: 'ssh:box' },
    linkedGitLabMR: 9,
    baseBranch: 'origin/topic',
    branchNameOverride: 'topic'
  })
  expect(created?.request.compareBaseRef).toBeUndefined()
  expect(created?.request.pushTarget).toBeUndefined()
})

it('creates without a merge request whose lookup never answered, or once it is removed', async () => {
  addTwinCopies()
  for (const removed of [false, true]) {
    store().openModal('new-workspace-composer', onThisComputer)
    const form = openForm()
    await pass(10)
    act(() => form.card().onQuickAgentChange(null))
    act(() => form.card().onSmartGitLabItemSelect(mergeRequest))
    if (removed) {
      act(() => form.card().onProjectHostSetupChange?.('setup-ssh:box'))
      act(() => form.card().onClearSmartNameSelection())
      act(() => form.card().onNameValueChange('cart'))
    }
    lookups.shift()!.fail()
    await pass(10)
    act(() => form.card().onCreate())
    await pass(10)
    lookups.splice(0).forEach(({ fail }) => fail())
    await pass(100)
    expect(requests()).toHaveLength(1)
    form.close()
    useAppStore.setState({ pendingWorktreeCreations: {} })
  }
})

it('ignores a late merge request answer from the host that was left', async () => {
  addTwinCopies()
  store().openModal('new-workspace-composer', onThisComputer)
  const form = openForm()
  await pass(10)
  act(() => form.card().onQuickAgentChange(null))
  act(() => form.card().onSmartGitLabItemSelect(mergeRequest))
  act(() => form.card().onProjectHostSetupChange?.('setup-ssh:box'))
  lookups.shift()!.answer({ baseBranch: 'upstream/topic' })
  await pass(10)
  expect(form.card()).toMatchObject({
    selectedRepoExecutionHostId: 'ssh:box',
    linkedWorkItem: { number: 9 }
  })
  expect(form.card().baseBranch).toBeUndefined()

  act(() => form.card().onProjectHostSetupChange?.('setup-local'))
  act(() => form.card().onCreate())
  await pass(10)
  lookups.shift()!.fail()
  await pass(100)
  expect(form.card().createError).toMatchObject({ message: 'timed out' })
})

it('drops what Create found for a typed pull request number when another host is picked', async () => {
  addTwinCopies()
  for (const answersAfterSwitch of [false, true]) {
    store().openModal('new-workspace-composer', onThisComputer)
    const form = openForm()
    await pass(10)
    act(() => form.card().onQuickAgentChange(null))
    act(() => form.card().onSetupAgentStartupPolicyChange('wait-for-setup'))
    act(() => form.card().onNameValueChange('#7'))
    act(() => form.card().onCreate())
    await pass(10)
    const [save, lookup] = lookups.splice(0)
    if (answersAfterSwitch) {
      act(() => form.card().onProjectHostSetupChange?.('setup-ssh:box'))
    }
    lookup!.answer({ baseBranch: 'refs/pull/7/head' })
    await pass(10)
    save!.fail()
    await pass(10)
    if (!answersAfterSwitch) {
      expect(form.card()).toMatchObject({
        creating: false,
        linkedWorkItem: { number: 7 },
        baseBranch: 'refs/pull/7/head'
      })
      act(() => form.card().onProjectHostSetupChange?.('setup-ssh:box'))
      expect(form.card().linkedWorkItem).toMatchObject({ number: 7 })
    }
    expect(form.card().selectedRepoExecutionHostId).toBe('ssh:box')
    expect(form.card().baseBranch).toBeUndefined()
    act(() => form.card().onCreate())
    await pass(10)
    lookups.splice(0).forEach(({ fail }) => fail())
    await pass(100)
    expect(form.card().createError).toMatchObject({ message: 'timed out' })
    expect(requests()).toEqual([])
    form.close()
  }
})

it('keeps a base picked by hand for a merge request when another host is picked', async () => {
  addTwinCopies()
  for (const pick of [
    (card: Card) => card.onBaseBranchChange?.('release'),
    (card: Card) => card.onSmartBranchSelect('release', 'release')
  ]) {
    store().openModal('new-workspace-composer', onThisComputer)
    const form = openForm()
    await pass(10)
    act(() => form.card().onQuickAgentChange(null))
    act(() => form.card().onSmartGitLabItemSelect(mergeRequest))
    lookups.shift()!.answer({ baseBranch: 'upstream/topic' })
    await pass(10)
    act(() => pick(form.card()))
    act(() => form.card().onSetupAgentStartupPolicyChange('wait-for-setup'))
    const reopened = await reopenAfterFailedCreate(form)
    act(() => reopened.card().onProjectHostSetupChange?.('setup-ssh:box'))
    await pass(10)
    expect(reopened.card()).toMatchObject({
      selectedRepoExecutionHostId: 'ssh:box',
      baseBranch: 'release'
    })
    reopened.close()
  }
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

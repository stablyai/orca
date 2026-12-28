// @vitest-environment happy-dom
import { createElement, isValidElement, type ComponentProps, type ReactNode } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
// Loaded up front: the first save would otherwise wait for this chunk.
import '@/store/repos/repo-deferred-actions'
import { getRepoRowIdentity } from '@/store/repos/repo-host-identity'
import type { StartPageDraft } from '@/store/slices/ui/start-page-state'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type { ProjectHostSetup } from '#shared/project/project-types'
import type { Repo } from '#shared/repository/repo-types'
import type { GitLabWorkItem } from '#shared/gitlab/gitlab-types'
import type { GitLabMrStartPoint } from '#shared/worktree/types'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import NewWorkspaceComposerCard from '../new-workspace/composer/NewWorkspaceComposerCard'
import { NewWorkspaceComposerBody } from './NewWorkspaceComposerBody'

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
const askEachTime: Partial<Repo> = {
  hookSettings: {
    mode: 'override',
    setupRunPolicy: 'ask',
    scripts: { setup: 'make', archive: '' }
  }
}
const initial = useAppStore.getState()
const store = () => useAppStore.getState()
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

/** Review lookups and project saves the host has not answered yet. */
let lookups: { asked?: unknown; answer: (base: GitLabMrStartPoint) => void; fail: () => void }[]

function silentHost(): unknown {
  return new Proxy(() => new Promise(() => {}), {
    get: (_target, key) =>
      key === 'then' ? undefined : String(key).startsWith('on') ? () => () => {} : silentHost()
  })
}

/** With `onDraftChange` it opens as a start page, which reports its draft. */
function openForm(onDraftChange?: (draft: StartPageDraft) => void): {
  card: () => Card
  update: () => void
  close: () => void
} {
  let card: Card | undefined
  const taskBox = {
    draftScopeKey: 'start-page:test',
    submitted: { current: null },
    threadListOnly: false,
    render: () => null
  }
  const body = () =>
    createElement(NewWorkspaceComposerBody, {
      modalData: store().modalData,
      ...(onDraftChange ? { taskBox, onDraftChange } : {}),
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
  const { rerender, unmount } = render(body())
  return { card: () => card!, update: () => rerender(body()), close: unmount }
}

function clickReopen(): void {
  const reopen = vi
    .mocked(toast.error)
    .mock.calls.map(([, options]) => options?.action)
    .find((action) => action && typeof action === 'object' && 'onClick' in action)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: found by its onClick above; the event is unused.
  ;(reopen as unknown as { onClick: () => void }).onClick()
}

/** Presses Create, lets the form close, fails the create and opens the form its error offers. */
async function reopenAfterFailedCreate(
  form: ReturnType<typeof openForm>,
  { savePick = false, beforeReopen = () => {} } = {}
) {
  act(() => {
    form.card().onCreate()
    if (savePick) {
      // Create waits for a pick made after the press, whose save then fails.
      form.card().onSetupAgentStartupPolicyChange('wait-for-setup')
    }
  })
  await pass(2000)
  form.close()
  vi.mocked(toast.error).mockClear()
  // A failed merge request lookup lets Create go on to the save.
  while (lookups.length > 0) {
    lookups.shift()!.fail()
    await pass(10)
  }
  beforeReopen()
  act(() => clickReopen())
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
  const pending = (asked: unknown) =>
    new Promise<GitLabMrStartPoint>((answer, reject) =>
      lookups.push({ asked, answer, fail: () => reject(new Error('timed out')) })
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

it('looks a pull request up after Reopen as it was picked, and only on that project copy', async () => {
  addTwinCopies()
  // The other copy can take its pull requests from a fork, with its own #7 or a branch of that name.
  for (const [listedFor, before, after, asks] of [
    ['shop', [], [], true],
    ['shop', [], ['ssh:box'], false],
    ['shop', [], ['ssh:box', 'local'], true],
    ['shop', ['ssh:box'], [], false],
    ['other', [], [], false]
  ] as const) {
    useAppStore.setState({ pendingWorktreeCreations: {} })
    store().openModal('new-workspace-composer', onThisComputer)
    const form = openForm()
    await pass(10)
    const runOn = async (card: () => Card, hosts: readonly string[]) => {
      for (const host of hosts) {
        act(() => card().onProjectHostSetupChange?.(`setup-${host}`))
        await pass(10)
      }
    }
    act(() => form.card().onQuickAgentChange(null))
    act(() => form.card().onSmartGitHubItemSelect({ ...pullRequest, repoId: listedFor }))
    await runOn(form.card, before)
    const reopened = await reopenAfterFailedCreate(form)
    await runOn(reopened.card, after)
    act(() => reopened.card().onCreate())
    await pass(10)
    // Without the branches the host would look for #7 upstream first, also for a fork's own #7.
    const asPicked = {
      repoId: 'shop',
      prNumber: 7,
      headRefName: 'fix-cart',
      baseRefName: 'main',
      wakeWslDistro: true
    }
    expect(lookups.map(({ asked }) => asked)).toEqual(asks ? [asPicked] : [])
    lookups.splice(0).forEach(({ fail }) => fail())
    await pass(100)
    expect(requests()).toMatchObject(asks ? [] : [{ linkedPR: 7, baseBranch: undefined }])
    expect(reopened.card().createError?.message).toBe(asks ? 'timed out' : undefined)
    reopened.close()
  }
})

it('looks a reopened pull request up only on its project copy, also from a saved draft', async () => {
  addTwinCopies()
  for (const [host, asks] of [
    ['local', 1],
    ['ssh:box', 0]
  ] as const) {
    useAppStore.setState({ pendingWorktreeCreations: {} })
    store().openModal('new-workspace-composer', onThisComputer)
    const form = openForm()
    await pass(10)
    act(() => form.card().onQuickAgentChange(null))
    act(() => form.card().onSmartGitHubItemSelect(pullRequest))
    ;(await reopenAfterFailedCreate(form)).close()

    let draft: StartPageDraft | undefined
    const page = openForm((reported) => (draft = reported))
    await pass(10)
    page.close()
    store().openModal('new-workspace-composer', JSON.parse(JSON.stringify(draft!.resume)))
    const resumed = openForm()
    await pass(10)
    act(() => resumed.card().onProjectHostSetupChange?.(`setup-${host}`))
    await pass(10)
    act(() => resumed.card().onCreate())
    await pass(10)
    expect(lookups).toHaveLength(asks)
    lookups.splice(0).forEach(({ fail }) => fail())
    await pass(100)
    expect(requests()).toMatchObject(asks ? [] : [{ linkedPR: 7, baseBranch: undefined }])
    resumed.close()
  }
})

it('leaves a form alone that is already open when Reopen is clicked', async () => {
  const review = (card: Card) => {
    card.onSmartGitHubItemSelect(pullRequest)
    card.onSetupDecisionChange('run')
  }
  const branch = (card: Card) => {
    card.onSmartNameModeChange?.('branches')
    card.onNameValueChange('fix/totals')
    card.onBaseBranchChange?.('release')
  }
  // With a setup script Create waits for the silent host before it saves.
  for (const [fill, setup] of [
    [review, askEachTime],
    [branch, {}]
  ] as const) {
    useAppStore.setState({ repos: [project('shop', setup), project('other', askEachTime)] })
    store().openModal('new-workspace-composer', {
      initialRepoId: 'shop',
      enableIssueAutomation: true
    })
    const failed = openForm()
    await pass(10)
    act(() => failed.card().onQuickAgentChange(null))
    act(() => fill(failed.card()))
    act(() => failed.card().onNoteChange('mind the totals'))
    act(() => {
      failed.card().onCreate()
      failed.card().onSetupAgentStartupPolicyChange('wait-for-setup')
    })
    await pass(2000)
    failed.close()

    store().openModal('new-workspace-composer', { initialRepoId: 'shop' })
    const open = openForm()
    await pass(10)
    act(() => open.card().onQuickAgentChange('codex'))
    act(() => open.card().onNameValueChange('another task'))
    const shown = () => {
      const card = open.card()
      const picked = [card.setupDecision, card.smartNameMode, card.quickAgent, card.baseBranch]
      return [card.name, card.note, card.linkedWorkItem, card.branchNameOverride, picked]
    }
    const before = shown()
    lookups.splice(0).forEach(({ fail }) => fail())
    await pass(10)
    act(() => clickReopen())
    open.update()
    await pass(10)
    expect(store().modalData).toMatchObject({ reopened: true })
    expect(store().modalData).not.toHaveProperty('enableIssueAutomation')
    expect(shown()).toEqual(before)
    // Only a reopened form keeps a setup answer across projects; this one must not start to.
    act(() => open.card().onSetupDecisionChange('run'))
    act(() => open.card().onRepoChange('other'))
    await pass(10)
    act(() => open.card().onRepoChange('shop'))
    await pass(10)
    expect(open.card().setupDecision).not.toBe('run')
    open.close()
    vi.mocked(toast.error).mockClear()
  }
})

it('takes no branch to the copy that is left when its own is gone by the time of Reopen', async () => {
  addTwinCopies()
  store().openModal('new-workspace-composer', onThisComputer)
  const form = openForm()
  await pass(10)
  act(() => form.card().onQuickAgentChange(null))
  act(() => form.card().onNameValueChange('totals'))
  act(() => form.card().onNoteChange('mind the totals'))
  act(() => form.card().onBaseBranchChange?.('release'))
  const reopened = await reopenAfterFailedCreate(form, {
    savePick: true,
    beforeReopen: () =>
      useAppStore.setState({
        repos: store().repos.filter((repo) => repo.connectionId),
        projectHostSetups: store().projectHostSetups.filter(({ hostId }) => hostId !== 'local')
      })
  })
  expect(reopened.card()).toMatchObject({
    selectedRepoExecutionHostId: 'ssh:box',
    note: 'mind the totals'
  })
  expect(reopened.card().baseBranch).toBeUndefined()
})

it('keeps a Run answer for the copy it was given on, not for the same project elsewhere', async () => {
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

it('waits for the save Create was pressed with before it reads the form', async () => {
  for (const [saved, typesShortcode] of [
    [true, false],
    [false, false],
    // The save ends while the emoji names are still loading.
    [false, true]
  ] as const) {
    useAppStore.setState({ pendingWorktreeCreations: {}, repos: [project('shop')] })
    store().openModal('new-workspace-composer', { initialRepoId: 'shop' })
    const form = openForm()
    await pass(10)
    act(() => form.card().onQuickAgentChange(null))
    act(() => form.card().onNameValueChange('totals'))
    if (typesShortcode) {
      vi.spyOn(form.card().pendingEmojiShortcodes!, 'isAwaited').mockReturnValue(true)
    }
    act(() => form.card().onSetupAgentStartupPolicyChange('wait-for-setup'))
    act(() => form.card().onCreate())
    expect(form.card().createDisabled).toBe(true)
    act(() => form.card().onNoteChange('typed meanwhile'))
    await pass(10)
    expect(requests()).toEqual([])
    const [save] = lookups.splice(0)
    if (saved) {
      const hookSettings = { setupAgentStartupPolicy: 'wait-for-setup' as const }
      save!.answer({ ...project('shop'), hookSettings } as never)
    } else {
      save!.fail()
    }
    await pass(5000)
    expect(requests()).toMatchObject(saved ? [{ note: 'typed meanwhile' }] : [])
    if (!saved) {
      expect(form.card()).toMatchObject({ name: 'totals', createDisabled: false })
    }
    form.close()
  }
})

it('looks a merge request up again after Reopen and sends nothing the first lookup resolved', async () => {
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
  const reopened = await reopenAfterFailedCreate(form, { savePick: true })
  act(() => reopened.card().onCreate())
  await pass(10)
  lookups.shift()!.fail()
  await pass(100)
  const [created] = Object.values(store().pendingWorktreeCreations)
  expect(created?.request.linkedGitLabMR).toBe(9)
  for (const field of [
    'baseBranch',
    'compareBaseRef',
    'branchNameOverride',
    'pushTarget'
  ] as const) {
    expect(created?.request[field]).toBeUndefined()
  }
})

it('keeps a base picked by hand beside a merge request after Reopen', async () => {
  for (const pick of [
    (card: Card) => card.onBaseBranchChange?.('release'),
    (card: Card) => card.onSmartBranchSelect('release', 'release')
  ]) {
    store().openModal('new-workspace-composer', { initialRepoId: 'shop' })
    const form = openForm()
    await pass(10)
    act(() => form.card().onQuickAgentChange(null))
    act(() => form.card().onSmartGitLabItemSelect(mergeRequest))
    lookups.shift()!.answer({ baseBranch: 'upstream/topic' })
    await pass(10)
    act(() => pick(form.card()))
    const reopened = await reopenAfterFailedCreate(form, { savePick: true })
    expect(reopened.card().baseBranch).toBe('release')
    reopened.close()
  }
})

it('keeps an answer for one of two copies that differ only by SSH connection', async () => {
  const [selected, twin] = ['one', 'two'].map((connectionId) =>
    project('shop', { executionHostId: 'local', connectionId })
  )
  const online = (targetId: string) =>
    [targetId, { targetId, status: 'connected', error: null, reconnectAttempt: 0 }] as const
  useAppStore.setState({
    repos: [selected!, twin!],
    sshConnectionStates: new Map([online('one'), online('two')])
  })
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

  store().openModal('new-workspace-composer', { initialRepoId: 'shop' })
  const form = openForm()
  await pass(10)
  act(() => form.card().onQuickAgentChange(null))
  act(() => form.card().onSmartGitHubItemSelect(pullRequest))
  act(() => form.card().onSetupDecisionChange('run'))
  const reopened = await reopenAfterFailedCreate(form)
  expect(reopened.card().setupDecision).toBe('run')
  // Its copy goes away: the answer is not for the one that is left.
  act(() => useAppStore.setState({ repos: [twin!] }))
  await pass(10)
  expect(reopened.card().setupDecision).not.toBe('run')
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

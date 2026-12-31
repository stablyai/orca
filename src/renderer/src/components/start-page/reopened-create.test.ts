// @vitest-environment happy-dom
import { createElement, isValidElement, type ComponentProps, type ReactNode } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import {
  clearComposerFormMemberDrafts,
  setComposerGitMembers,
  setComposerMemberBaseBranch
} from '@/lib/workspace/creation/composer-member-base-branches-draft'
import { loadQuickStartupPlan } from '@/hooks/composer-state/submission/load-quick-startup-plan'
import { useAppStore } from '@/store'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { GitHubPrStartPoint } from '#shared/worktree/types'
import type { RepoHookSettings } from '#shared/workspace-setup/orca-yaml-hook-types'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import NewWorkspaceComposerCard from '../new-workspace/composer/NewWorkspaceComposerCard'
import { NewWorkspaceComposerBody } from './NewWorkspaceComposerBody'

type Card = ComponentProps<typeof NewWorkspaceComposerCard>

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

/** Pull request lookups the host has not answered yet. */
let lookups: { asked: unknown; answer: (base: GitHubPrStartPoint) => void; fail: () => void }[]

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

function clickReopen(): void {
  const reopen = vi
    .mocked(toast.error)
    .mock.calls.map(([, options]) => options?.action)
    .find((action) => action && typeof action === 'object' && 'onClick' in action)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: found by its onClick above; the event is unused.
  ;(reopen as unknown as { onClick: () => void }).onClick()
  vi.mocked(toast.error).mockClear()
}

const requests = () => Object.values(store().pendingWorktreeCreations).map(({ request }) => request)

const asksForSetup: RepoHookSettings = {
  mode: 'auto',
  setupRunPolicy: 'ask',
  scripts: { setup: 'make', archive: '' }
}

/** Issue lookups stay open until the returned function fails the last one. */
function holdIssueLookup(): () => void {
  let fail = () => {}
  const known = window.api
  const workItem = () => new Promise((_, reject) => (fail = () => reject(new Error('timed out'))))
  const check = async () => ({ hasHooks: false, hooks: null, mayNeedUpdate: false })
  window.api = new Proxy(known, {
    get: (api, key) =>
      key === 'gh'
        ? { workItem, repoSlug: async () => ({ owner: 'acme', repo: 'shop' }) }
        : key === 'hooks'
          ? { check }
          : Reflect.get(api, key)
  })
  return () => fail()
}

// Fake time doesn't wait for a real import, so load it before the first create.
beforeAll(async () => {
  await loadQuickStartupPlan()
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.spyOn(toast, 'error').mockReturnValue('')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  lookups = []
  const resolvePrBase = (asked: unknown) =>
    new Promise<GitHubPrStartPoint>((answer, reject) =>
      lookups.push({ asked, answer, fail: () => reject(new Error('timed out')) })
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
                    get: (_, method) => (method === 'resolvePrBase' ? resolvePrBase : silentHost())
                  }
                )
              : silentHost()
      }
    )
  })
  useAppStore.setState(
    {
      ...initial,
      settings: { ...getDefaultSettings('/home'), defaultTuiAgent: 'claude' },
      repos: [
        {
          id: 'shop',
          path: '/work/shop',
          displayName: 'shop',
          badgeColor: '#000',
          addedAt: 0,
          kind: 'git'
        }
      ]
    },
    true
  )
  store().openModal('new-workspace-composer', { initialRepoId: 'shop' })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('creates from the pull request, with its note, each time a failed create is reopened', async () => {
  let form = openForm()
  await pass(50)
  act(() => form.card().onSmartGitHubItemSelect(pullRequest))
  act(() => form.card().onNoteChange('mind the totals'))
  const { asked, answer } = lookups.shift()!
  answer({ baseBranch: 'refs/pull/7/head' })
  await pass(10)
  act(() => form.card().onCreate())
  await pass(100)
  form.close()

  const [request] = requests()
  const failsWithoutPlan = () => {
    useAppStore.setState({ pendingWorktreeCreations: {} })
    act(() => request!.creationStartup!.onLegacyPreparationFailure!(new Error('no startup plan')))
  }
  const failsAfterClosing = async () => {
    lookups.splice(0).forEach(({ fail }) => fail())
    await pass(10)
  }
  for (const [failed, next] of [
    [failsWithoutPlan, () => pass(2000)],
    [failsAfterClosing, () => pass(10)]
  ] as const) {
    await failed()
    act(() => clickReopen())
    form = openForm()
    await pass(50)
    act(() => form.card().onCreate())
    await next()
    form.close()
    // Without its branches the host could take another pull request with this number.
    expect(lookups.map((lookup) => lookup.asked)).toEqual([asked])
  }

  lookups.shift()!.answer({ baseBranch: 'refs/pull/7/head' })
  await pass(100)
  expect(requests()).toMatchObject([
    { linkedPR: 7, baseBranch: 'refs/pull/7/head', note: 'mind the totals' }
  ])
})

it('still tells a generated note from a typed one after Reopen', async () => {
  const review = (number: number): GitHubWorkItem => ({
    ...pullRequest,
    number,
    title: `Change ${number}`,
    url: `https://github.com/acme/shop/pull/${number}`
  })
  useAppStore.setState({ repos: [...store().repos, { ...store().repos[0]!, id: 'other' }] })
  for (const [typed, failsAfterClosing] of [
    ['', true],
    ['', false],
    ['mind the totals', true],
    ['mind the totals', false]
  ] as const) {
    useAppStore.setState({ pendingWorktreeCreations: {} })
    store().openModal('new-workspace-composer', { initialRepoId: 'shop' })
    let form = openForm()
    await pass(50)
    const pick = (number: number) => act(() => form.card().onSmartGitHubItemSelect(review(number)))
    const findBase = async () => {
      lookups.shift()!.answer({ baseBranch: 'refs/pull/head' })
      await pass(100)
    }
    pick(7)
    await findBase()
    if (typed) {
      act(() => form.card().onNoteChange(typed))
    }
    // The other project's form keeps the note of #7 until #8 is found.
    act(() => form.card().onRepoChange('other'))
    pick(8)
    act(() => form.card().onCreate())
    await pass(failsAfterClosing ? 2000 : 10)
    if (failsAfterClosing) {
      lookups.shift()!.fail()
      await pass(10)
    } else {
      await findBase()
      const [request] = requests()
      act(() => request!.creationStartup!.onLegacyPreparationFailure!(new Error('no startup plan')))
    }
    form.close()
    act(() => clickReopen())
    form = openForm()
    await pass(50)
    act(() => form.card().onClearSmartNameSelection())
    pick(9)
    await findBase()
    expect(form.card().note).toBe(typed || 'PR #9 — Change 9')
    form.close()
  }
})

it('brings back a picked Skip that equalled the default, after the default became Run', async () => {
  const setPolicy = (setupRunPolicy: 'skip-by-default' | 'run-by-default') =>
    useAppStore.setState({
      repos: [{ ...store().repos[0]!, hookSettings: { ...asksForSetup, setupRunPolicy } }]
    })
  setPolicy('skip-by-default')
  const failLookup = holdIssueLookup()
  let form = openForm()
  await pass(50)
  act(() => form.card().onNameValueChange('#12'))
  act(() => form.card().onSetupDecisionChange('skip'))
  act(() => form.card().onCreate())
  await pass(2000)
  form.close()
  failLookup()
  await pass(10)
  setPolicy('run-by-default')
  act(() => clickReopen())
  form = openForm()
  await pass(50)
  expect(form.card().setupDecision).toBe('skip')
})

it.each([
  ['skip', 'skip'],
  // Its script may have changed since, so the question is open again.
  ['run', null]
] as const)(
  'reopens on the picked branch after a lookup failed late; %s comes back as %s',
  async (picked, reopened) => {
    useAppStore.setState({ repos: [{ ...store().repos[0]!, hookSettings: asksForSetup }] })
    const failLookup = holdIssueLookup()
    let form = openForm()
    await pass(50)
    act(() => form.card().onNameValueChange('#12'))
    act(() => form.card().onBaseBranchChange!('origin/release'))
    act(() => form.card().onSetupDecisionChange(picked))
    act(() => form.card().onCreate())
    await pass(2000)
    form.close()
    failLookup()
    await pass(10)
    act(() => clickReopen())

    form = openForm()
    await pass(50)
    expect(form.card().setupDecision).toBe(reopened)
    if (reopened === null) {
      act(() => form.card().onSetupDecisionChange('skip'))
    }
    act(() => form.card().onNameValueChange('patch'))
    act(() => form.card().onCreate())
    await pass(100)
    expect(requests()).toMatchObject([
      { name: 'patch', baseBranch: 'origin/release', setupDecision: 'skip' }
    ])
  }
)

it.each([
  ['drops repo picks when a repo has left the project', false, false],
  ['keeps repo picks', true, false],
  ['does not bring cleared repo picks back when a repo is added', true, true]
])('%s', async (_name, stays, clears) => {
  const project = (...repoIds: string[]) => ({
    id: 'team',
    displayName: 'team',
    badgeColor: '#000',
    sourceRepoIds: ['shop'],
    members: repoIds.map((repoId) => ({
      id: repoId,
      repoId,
      displayName: repoId,
      kind: 'git' as const
    })),
    createdAt: 0,
    updatedAt: 0
  })
  const { path } = store().repos[0]!
  useAppStore.setState({
    projects: [project('shop', 'docs')],
    projectHostSetups: [
      {
        id: 'shop',
        projectId: 'team',
        hostId: 'local',
        repoId: 'shop',
        path,
        displayName: 'shop',
        setupState: 'ready',
        setupMethod: 'legacy-repo',
        createdAt: 0,
        updatedAt: 0
      }
    ]
  })
  const failLookup = holdIssueLookup()
  let form = openForm()
  await pass(50)
  act(() => form.card().onNameValueChange('#12'))
  setComposerGitMembers(null, 'team', ['shop'])
  setComposerMemberBaseBranch(null, 'team', 'shop', 'release')
  await pass(10)
  act(() => form.card().onCreate())
  await pass(2000)
  form.close()
  failLookup()
  await pass(10)
  if (!stays) {
    useAppStore.setState({ projects: [project('shop')] })
  }
  act(() => clickReopen())
  form = openForm()
  await pass(50)
  if (clears) {
    act(() => clearComposerFormMemberDrafts(null))
    act(() => useAppStore.setState({ projects: [project('shop', 'docs', 'site')] }))
  }
  act(() => form.card().onNameValueChange('patch'))
  act(() => form.card().onCreate())
  await pass(100)
  // Hidden with a single repo, they would still win over the branch the form shows.
  expect(requests().map((request) => request.memberBaseBranches)).toEqual([
    stays && !clears ? { shop: 'release' } : undefined
  ])
})

it.each([
  ['picking a project with the same repo id on another host', false, 'there'],
  ['a link that switches to it', false, null],
  ['picking it after the own project was removed', true, 'there'],
  ['picking one with the same VM recipe after the removal', true, 'other']
] as const)('drops every restored choice on %s', async (_way, removed, picked) => {
  const repo = { ...store().repos[0]!, hookSettings: asksForSetup }
  const other = { ...repo, id: 'other', path: '/work/other' }
  const box = 'ssh:box' as const
  const setup = (id: string, hostId: 'local' | typeof box, { id: repoId, path } = repo) => ({
    id,
    projectId: `project-${id}`,
    hostId,
    repoId,
    path,
    displayName: id,
    setupState: 'ready' as const,
    setupMethod: 'legacy-repo' as const,
    createdAt: 0,
    updatedAt: 0
  })
  const project = (id: string) => ({
    id: `project-${id}`,
    displayName: id,
    badgeColor: '#000',
    sourceRepoIds: [repo.id],
    createdAt: 0,
    updatedAt: 0
  })
  const failLookup = holdIssueLookup()
  const known = window.api
  const listRecipes = async () => ({ status: 'ok', recipes: [{ id: 'vm', name: 'VM' }] })
  window.api = new Proxy(known, {
    get: (api, key) => (key === 'ephemeralVm' ? { listRecipes } : Reflect.get(api, key))
  })
  useAppStore.setState({
    settings: { ...store().settings!, experimentalEphemeralVms: true },
    sshTargetLabels: new Map([['box', 'box']]),
    repos: [repo, { ...repo, connectionId: 'box' }, other],
    projects: [project('here'), project('there'), project('other')],
    projectHostSetups: [setup('here', 'local'), setup('there', box), setup('other', 'local', other)]
  })
  store().openModal('new-workspace-composer', {
    initialRepoId: repo.id,
    initialWorkspaceTarget: {
      projectId: 'project-here',
      hostId: 'local',
      projectHostSetupId: 'here'
    }
  })
  let form = openForm()
  await pass(50)
  act(() => form.card().onNameValueChange('#12'))
  act(() => form.card().onBaseBranchChange!('origin/release'))
  act(() => form.card().onEphemeralVmRecipeChange!('vm'))
  act(() =>
    form.card().onSparseSelectPreset!({
      id: 'docs',
      name: 'docs',
      repoId: repo.id,
      directories: ['docs'],
      createdAt: 0,
      updatedAt: 0
    })
  )
  act(() => form.card().onSetupDecisionChange('skip'))
  act(() => form.card().onCreate())
  await pass(2000)
  form.close()
  failLookup()
  await pass(10)
  if (removed) {
    useAppStore.setState(({ repos, projectHostSetups }) => ({
      repos: repos.slice(1),
      projectHostSetups: projectHostSetups.slice(1)
    }))
  }
  act(() => clickReopen())
  form = openForm()
  await pass(50)
  expect(form.card().selectedProjectId).toBe(removed ? null : 'project-here')
  act(() => {
    if (picked) {
      form.card().onProjectChange(`project-${picked}`)
    } else {
      useAppStore.setState({ workspaceHostScope: box })
    }
  })
  if (!picked) {
    act(() => form.card().onRepoChange(repo.id))
  }
  await pass(50)
  expect(form.card()).toMatchObject({
    selectedProjectId: `project-${picked ?? 'there'}`,
    baseBranch: undefined,
    sparseSelectedPresetId: null,
    selectedEphemeralVmRecipeId: null,
    setupDecision: null
  })
})

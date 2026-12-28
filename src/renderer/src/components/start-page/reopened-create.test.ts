// @vitest-environment happy-dom
import { createElement, isValidElement, type ComponentProps, type ReactNode } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
// Loaded up front: the first save would otherwise wait for this chunk.
import '@/store/repos/repo-deferred-actions'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { Repo } from '#shared/repository/repo-types'
import type { GitHubPrStartPoint } from '#shared/worktree/types'
import { buildSetupAgentStartupHookSettings } from '#shared/workspace-setup/repo-hook-settings-defaults'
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
const shop: Repo = {
  id: 'shop',
  path: '/work/shop',
  displayName: 'shop',
  badgeColor: '#000',
  addedAt: 0,
  kind: 'git'
}
const initial = useAppStore.getState()
const store = () => useAppStore.getState()
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

/** Project saves the host has not answered yet. */
let saves: { answer: (saved: Repo) => void; fail: () => void }[]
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

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  vi.spyOn(toast, 'error').mockReturnValue('')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  lookups = []
  saves = []
  const resolvePrBase = (asked: unknown) =>
    new Promise<GitHubPrStartPoint>((answer, reject) =>
      lookups.push({ asked, answer, fail: () => reject(new Error('timed out')) })
    )
  const update = () =>
    new Promise<Repo>((answer, reject) =>
      saves.push({ answer, fail: () => reject(new Error('refused')) })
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
              : key === 'repos'
                ? new Proxy(
                    {},
                    { get: (_, method) => (method === 'update' ? update : silentHost()) }
                  )
                : silentHost()
      }
    )
  })
  useAppStore.setState(
    {
      ...initial,
      settings: { ...getDefaultSettings('/home'), defaultTuiAgent: 'claude' },
      repos: [shop]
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

it('waits for the Wait choice Create was pressed with, then creates from the form as it is', async () => {
  for (const [saved, typesShortcode, picksAfterPress] of [
    [true, false, false],
    [false, false, false],
    // The save ends while the emoji names are still loading.
    [false, true, false],
    [false, false, true]
  ] as const) {
    useAppStore.setState({ pendingWorktreeCreations: {}, repos: [shop] })
    store().openModal('new-workspace-composer', { initialRepoId: 'shop' })
    const form = openForm()
    await pass(50)
    act(() => form.card().onNameValueChange('totals'))
    if (typesShortcode) {
      vi.spyOn(form.card().pendingEmojiShortcodes!, 'isAwaited').mockReturnValue(true)
    }
    const steps = [
      () => form.card().onSetupAgentStartupPolicyChange('wait-for-setup'),
      () => form.card().onCreate()
    ]
    for (const step of picksAfterPress ? steps.toReversed() : steps) {
      act(step)
    }
    expect(form.card().createDisabled).toBe(true)
    act(() => form.card().onNoteChange('typed meanwhile'))
    await pass(10)
    expect(requests()).toEqual([])
    const save = saves.shift()!
    if (saved) {
      save.answer({
        ...shop,
        hookSettings: buildSetupAgentStartupHookSettings(undefined, 'wait-for-setup')
      })
    } else {
      save.fail()
    }
    await pass(5000)
    expect(requests()).toMatchObject(saved ? [{ note: 'typed meanwhile' }] : [])
    if (!saved) {
      expect(form.card()).toMatchObject({ name: 'totals', createDisabled: false })
    }
    form.close()
  }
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

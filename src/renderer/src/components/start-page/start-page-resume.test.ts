// @vitest-environment happy-dom
import { createElement, isValidElement, type ComponentProps, type ReactNode } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { GitHubWorkItem } from '#shared/github/work-items/work-item-types'
import type { Repo } from '#shared/repository/repo-types'
import NewWorkspaceComposerCard from '../new-workspace/composer/NewWorkspaceComposerCard'
import { NewWorkspaceComposerBody } from './NewWorkspaceComposerBody'

type Card = ComponentProps<typeof NewWorkspaceComposerCard>
type PrBase = { baseBranch: string; compareBaseRef?: string }

const project = (id: string): Repo => ({
  id,
  path: `/work/${id}`,
  displayName: id,
  badgeColor: '#000',
  addedAt: 0,
  kind: 'git'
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
  act(() => form.card().onQuickAgentChange(null))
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
          key === 'worktrees'
            ? new Proxy(
                {},
                {
                  get: (_api, method) => (method === 'resolvePrBase' ? resolvePrBase : silentHost())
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

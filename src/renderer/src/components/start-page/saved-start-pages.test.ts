// @vitest-environment happy-dom
import { createElement, isValidElement, type ComponentProps, type ReactNode } from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { clearNativeChatComposerDraftsForTests } from '@/store/native-chat/drafts/native-chat-draft-reset'
import {
  readNativeChatComposerDraft,
  updateNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import NewWorkspaceComposerCard from '../new-workspace/composer/NewWorkspaceComposerCard'
import { NewWorkspaceComposerBody } from './NewWorkspaceComposerBody'
import { keepStartPages } from './saved-start-pages'
import { claimStartPage, ownStartPage, releaseStartPage } from './start-page-claims'
import { settleStartPage } from './start-page-drafts'

type Card = ComponentProps<typeof NewWorkspaceComposerCard>

const REPO = 'repo-1'
const PARENT = 'repo-1::/work/parent'
const repo = { id: REPO, path: '/work/shop', displayName: 'shop', badgeColor: '#000', addedAt: 0 }
const parent = {
  id: PARENT,
  repoId: REPO,
  path: '/work/parent',
  branch: 'refs/heads/parent',
  displayName: 'parent',
  lastActivityAt: 0
}
const initial = useAppStore.getState()
const store = () => useAppStore.getState()
const entries = () => Object.keys(localStorage).filter((name) => name.includes('startPageDraft'))
const settled = () => act(() => vi.advanceTimersByTimeAsync(20))

/** Nothing on the host answers, so whatever comes back came from the draft. */
function silentHost(): unknown {
  return new Proxy(() => new Promise(() => {}), {
    get: (_target, key) =>
      key === 'then' ? undefined : String(key).startsWith('on') ? () => () => {} : silentHost()
  })
}

/** Web Locks as the browser shares them between windows. */
const heldElsewhere = new Set<string>()
const locks = {
  request: async (name: string, _options: unknown, hold: (lock: object | null) => unknown) => {
    await hold(heldElsewhere.has(name) ? null : {})
  }
}

function openWindow(kind: 'main' | 'project'): void {
  Object.defineProperty(navigator, 'locks', { value: locks, configurable: true })
  Object.assign(window, {
    api: new Proxy(
      { ownership: { windowKind: kind, windowKey: kind } },
      { get: (known, key) => (key === 'ownership' ? known.ownership : silentHost()) }
    )
  })
}

/** The page's form without its layout: every hook runs, and its fields are the props it hands out. */
function openForm(id: number): { card: () => Card; close: () => void } {
  const page = store().startPages.find((candidate) => candidate.id === id)
  let card: Card | undefined
  const capture = (form: ReactNode): null => {
    const parts = isValidElement<{ children: ReactNode[] }>(form) ? form.props.children : []
    card = parts.find(
      (part): part is React.ReactElement<Card> =>
        isValidElement(part) && part.type === NewWorkspaceComposerCard
    )?.props
    return null
  }
  const { unmount } = render(
    createElement(NewWorkspaceComposerBody, {
      modalData: page?.data ?? {},
      onClose: (outcome) => settleStartPage(id, outcome),
      isSubmissionCancelled: () => false,
      renderPage: capture,
      taskBox: {
        draftScopeKey: `start-page:${page?.key}`,
        threadListOnly: false,
        render: () => null
      },
      onDraftChange: (draft) => store().reportStartPageDraft(id, draft)
    })
  )
  return {
    card: () => {
      if (!card) {
        throw new Error('the form drew no fields')
      }
      return card
    },
    close: unmount
  }
}

function writeDraft(task: string, data: Record<string, unknown> = {}): number {
  act(() => store().openModal('new-workspace-composer', { initialRepoId: REPO, ...data }))
  const { id, key } = store().startPages.at(-1)!
  updateNativeChatComposerDraft(`start-page:${key}`, { text: task }, 'immediate')
  return id
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  openWindow('main')
  useAppStore.setState(
    {
      ...initial,
      settings: { ...initial.settings!, experimentalUnifiedSidebar: true },
      repos: [repo],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the form reads only the fields given here.
      worktreesByRepo: { [REPO]: [parent] } as unknown as typeof initial.worktreesByRepo,
      sparsePresetsByRepo: {
        [REPO]: [
          {
            id: 'api',
            repoId: REPO,
            name: 'api only',
            directories: ['api'],
            createdAt: 0,
            updatedAt: 0
          }
        ]
      }
    },
    true
  )
})

afterEach(() => {
  cleanup()
  act(() => store().closeStartPage('all'))
  clearNativeChatComposerDraftsForTests()
  localStorage.clear()
  heldElsewhere.clear()
  Reflect.deleteProperty(navigator, 'locks')
  vi.useRealTimers()
})

it('brings every choice of a draft back after a restart', async () => {
  const quit = keepStartPages('profile')
  const id = writeDraft('Fix the cart', { startsWorkspace: true })
  const form = openForm(id)
  act(() => form.card().onSmartBranchSelect?.('refs/heads/develop', 'develop'))
  act(() => form.card().onReuseSelectedBranchChange?.(false))
  act(() => form.card().onBranchNameOverrideChange?.('typed/branch'))
  act(() => form.card().onSetupDecisionChange('skip'))
  act(() => form.card().onParentWorktreeIdChange?.(PARENT))
  act(() => form.card().onNoteChange('a note'))
  act(() => form.card().onSparseSelectPreset(store().sparsePresetsByRepo[REPO]![0]!))
  act(() => form.card().onQuickAgentChange('codex', 'terminal'))
  act(() => window.dispatchEvent(new Event('pagehide')))
  form.close()
  quit()
  act(() => store().closeStartPage('all'))

  const quitAgain = keepStartPages('profile')
  await settled()
  const [draft] = store().startPages
  expect(draft).toMatchObject({ shown: false, draft: { text: 'Fix the cart', repoId: REPO } })
  const reopened = openForm(draft!.id)
  expect(reopened.card()).toMatchObject({
    name: 'develop',
    baseBranch: 'refs/heads/develop',
    canReuseSelectedBranch: true,
    reuseSelectedBranch: false,
    branchNameOverride: 'typed/branch',
    setupDecision: 'skip',
    parentWorktreeId: PARENT,
    note: 'a note',
    sparseSelectedPresetId: 'api',
    sparseSelectedPresetName: 'api only',
    quickAgent: 'codex',
    startPage: { startsThread: false }
  })
  quitAgain()
})

it('leaves the drafts another window has open alone', async () => {
  const quit = keepStartPages('profile')
  openForm(writeDraft('Its own')).close()
  act(() => window.dispatchEvent(new Event('pagehide')))
  quit()
  act(() => store().closeStartPage('all'))
  const [own] = entries()
  const theirs = 'orca:startPageDraft:v1:profile:theirs'
  localStorage.setItem(theirs, localStorage.getItem(own!)!.replace('Its own', 'Theirs'))
  updateNativeChatComposerDraft('start-page:theirs', { text: 'Theirs' }, 'immediate')

  openWindow('project')
  const quitProject = keepStartPages('profile')
  await settled()
  expect(store().startPages).toEqual([])
  quitProject()

  openWindow('main')
  heldElsewhere.add('orca:start-page:theirs')
  const quitAgain = keepStartPages('profile')
  await settled()
  expect(store().startPages.map(({ draft }) => draft.text)).toEqual(['Its own'])
  act(() => store().closeStartPage(store().startPages[0]!.id))
  await settled()
  expect(entries()).toEqual([theirs])
  expect(readNativeChatComposerDraft('start-page:theirs').text).toBe('Theirs')
  quitAgain()
})

it('yields a pending claim to an earlier window that missed the initial request', async () => {
  Object.defineProperty(navigator, 'locks', { value: undefined, configurable: true })
  const key = 'contested'
  const control = 'control'
  const from = '0-0.1'
  const pending = claimStartPage(key)
  const peer = new BroadcastChannel('orca-start-pages')
  try {
    ownStartPage(control)
    const reply = Promise.withResolvers<void>()
    peer.onmessage = ({ data }) => {
      if (data.to === from && data.taken === control) {
        reply.resolve()
      }
    }
    peer.postMessage({ wanted: key, from })
    // The control reply confirms the preceding request was delivered on the same channel.
    peer.postMessage({ wanted: control, from })
    await reply.promise
    vi.advanceTimersByTime(500)
    expect(await pending).toBe(false)
  } finally {
    releaseStartPage(key)
    releaseStartPage(control)
    peer.close()
  }
})

it('brings a draft back from New once its create fails and drops it once the workspace exists', async () => {
  const quit = keepStartPages('profile')
  const id = writeDraft('Fix the login')
  openForm(id).close()
  const scope = `start-page:${store().startPages[0]!.key}`
  const pressNew = (data: Record<string, unknown> = {}) => {
    act(() => {
      store().leaveStartPage()
      store().openModal('new-workspace-composer', { telemetrySource: 'sidebar', ...data })
    })
    return store().startPages.find(({ shown }) => shown)?.draft.text
  }
  expect(pressNew()).toBe('Fix the login')
  expect(pressNew({ initialRepoId: REPO, startsWorkspace: true })).toBe('Fix the login')
  expect(pressNew({ initialRepoId: 'another' })).toBe('')
  expect(pressNew({ prefilledName: 'from an issue' })).toBe('')
  const startPageDraft = { scope, text: 'Fix the login', images: [] }
  act(() => {
    store().beginPendingWorktreeCreation({
      creationId: 'creation',
      phase: 'creating',
      status: 'creating',
      startedAt: 0,
      indeterminate: false,
      loaderVisible: true,
      request: {
        repoId: REPO,
        name: 'login',
        setupDecision: 'inherit',
        agent: 'codex',
        pendingFirstAgentMessageRename: false,
        note: '',
        startupPlan: null,
        quickPrompt: 'Fix the login',
        quickTelemetry: null,
        startPageDraft
      }
    })
    settleStartPage(id, 'creating')
  })
  expect(pressNew()).toBe('')
  act(() => store().updatePendingWorktreeCreation('creation', { status: 'error' }))
  expect(pressNew()).toBe('Fix the login')
  act(() => store().leaveStartPage())
  const failed = Promise.withResolvers<boolean>()
  act(() => store().finishStartPageDraft(startPageDraft, failed.promise))
  expect(pressNew()).toBe('')
  await act(async () => failed.resolve(false))
  expect(pressNew()).toBe('Fix the login')
  act(() => store().leaveStartPage())
  const sent = Promise.withResolvers<boolean>()
  act(() => store().finishStartPageDraft(startPageDraft, sent.promise))
  expect(pressNew()).toBe('')
  await act(async () => sent.resolve(true))
  expect(pressNew()).toBe('')
  expect(entries()).toEqual([])
  expect(readNativeChatComposerDraft(scope).text).toBe('')
  quit()
})

it('keeps edits made while a thread is opening', () => {
  const id = writeDraft('First task')
  const scope = `start-page:${store().startPages[0]!.key}`
  openForm(id)
  const submitted = readNativeChatComposerDraft(scope)
  act(() => updateNativeChatComposerDraft(scope, { text: 'Next task' }, 'immediate'))
  act(() => settleStartPage(id, 'created', submitted))
  expect(readNativeChatComposerDraft(scope).text).toBe('Next task')
  expect(store().startPages[0]).toMatchObject({ shown: false, draft: { text: 'Next task' } })
})

it('keeps a replacement attachment when workspace creation finishes with the same draft text', () => {
  const id = writeDraft('Review')
  const scope = `start-page:${store().startPages[0]!.key}`
  openForm(id)
  const images = [{ id: 'one', path: '/before.png' }]
  act(() => updateNativeChatComposerDraft(scope, { images }, 'immediate'))
  act(() => settleStartPage(id, 'creating'))
  act(() =>
    updateNativeChatComposerDraft(
      scope,
      { images: [{ id: 'two', path: '/after.png' }] },
      'immediate'
    )
  )
  act(() => store().finishStartPageDraft({ scope, text: 'Review', images }))
  expect(readNativeChatComposerDraft(scope).images).toEqual([{ id: 'two', path: '/after.png' }])
})

it.each(['thread', 'workspace'])(
  'keeps a different skill with the same token after %s creation',
  (kind) => {
    const id = writeDraft('/review')
    const scope = `start-page:${store().startPages[0]!.key}`
    openForm(id)
    const pick = (path: string) => {
      const skill = { type: 'nativeChatSkill', attrs: { token: '/review', path } }
      const document = { type: 'doc', content: [{ type: 'paragraph', content: [skill] }] }
      act(() => updateNativeChatComposerDraft(scope, { document }, 'immediate'))
      return document
    }
    pick('/one/SKILL.md')
    const submitted = readNativeChatComposerDraft(scope)
    const replacement = pick('/two/SKILL.md')
    act(() => {
      if (kind === 'thread') {
        settleStartPage(id, 'created', submitted)
      } else {
        settleStartPage(id, 'creating', submitted)
        store().finishStartPageDraft({ scope, ...submitted })
      }
    })
    expect(readNativeChatComposerDraft(scope).document).toEqual(replacement)
  }
)

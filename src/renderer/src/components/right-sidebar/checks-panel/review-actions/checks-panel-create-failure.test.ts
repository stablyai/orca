// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { useRef } from 'react'
import { expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { useMountedRef } from '@/hooks/useMountedRef'
import { useChecksPanelCreateReview } from './use-checks-panel-create-review'

type CreateGroups = Parameters<typeof useChecksPanelCreateReview>[0]
const state = vi.hoisted(() => ({
  activeWorktreeId: 'a',
  links: new Array<[string, unknown, number]>(),
  result: Promise.resolve<unknown>(null)
}))
vi.mock('@/store/index', () => ({ useAppStore: { getState: () => state } }))
vi.mock('@/store/actions', () => ({
  appStoreActions: {
    createStackedHostedReview: () => state.result,
    updateWorktreeMeta: (id: string, meta: unknown) =>
      state.links.push([id, meta, toast.getHistory().length]),
    setRightSidebarOpen() {},
    setRightSidebarTab() {}
  }
}))
vi.mock('@/lib/browser/navigation/app-http-link-open', () => ({}))

// #90220: leaving Checks during creation could silently lose a stack failure after the PR was created.
it.each(['tab unmount', 'context reset', 'worktree switch', 'unchanged', 'no PR'])(
  'reports the create result once (%s)',
  async (mode) => {
    state.activeWorktreeId = 'a'
    state.links = []
    const before = toast.getHistory().length
    const pending = Promise.withResolvers<unknown>()
    state.result = pending.promise
    const errors: string[] = []
    const renderPanel = () =>
      renderHook(
        (key: string) => {
          const panelContextKeyRef = useRef(key)
          panelContextKeyRef.current = key
          const groups: unknown = {
            workspace: {
              activeWorktreeId: 'a',
              branch: 'topic',
              repo: { id: 'repo', path: '/repo' },
              operationStore: { getState: () => ({ createReviewDraft: null }) }
            },
            panel: { mountedRef: useMountedRef(), panelContextKey: key, panelContextKeyRef },
            creation: {
              createPrInFlightRef: useRef(null),
              setCreatePrError: (error: string | null) => {
                if (error) {
                  errors.push(error)
                }
              },
              setIsCreatingPr() {}
            },
            gitStatus: { setGitStatusRefreshNonce() {} },
            eligibility: {
              createComposerOpen: true,
              hostedReviewCreateCopy: {},
              hostedReviewCreateProvider: 'github',
              prCreationDefaults: {}
            },
            composer: { prImageUploadPendingRef: useRef(false), prBase: 'main', prTitle: 'Topic' },
            branchActions: {},
            review: {},
            polling: {},
            reviewActions: { refreshLinkedGitHubPullRequest() {} }
          }
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The fixture supplies only the groups read during stacked creation and linking.
          return useChecksPanelCreateReview(groups as CreateGroups)
        },
        { initialProps: 'create' }
      )
    const hook = renderPanel()
    const done = hook.result.current.handleCreatePullRequest(true)
    if (mode === 'tab unmount') {
      hook.unmount()
    }
    if (mode === 'worktree switch') {
      state.activeWorktreeId = 'b'
    }
    if (mode === 'context reset' || mode === 'worktree switch') {
      hook.rerender('other')
    }
    pending.resolve(
      mode === 'no PR'
        ? { ok: false, error: 'Denied' }
        : {
            ok: false,
            reason: 'stack_registration_failed',
            error: 'fallback',
            createdReview: { number: 42, url: 'https://example.org/42' }
          }
    )
    await done
    const remount = mode === 'tab unmount' ? renderPanel() : hook
    remount.unmount()
    const notices = toast.getHistory().slice(before)
    if (mode === 'no PR') {
      expect(notices).toEqual([])
      expect(errors).toEqual(['Denied'])
      expect(state.links).toEqual([])
      return
    }
    expect(notices).toMatchObject([{ type: 'error' }])
    expect(state.links).toMatchObject([['a', { linkedPR: 42 }, before + 1]])
    expect(errors).toEqual([])
  }
)

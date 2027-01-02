// @vitest-environment happy-dom
import { createElement } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { getRepoHostIdentity } from '#shared/repository/repo-host-identity'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useCornerCards } from '@/lib/notifications/corner-card-turns'
import { useAppStore } from '@/store'
import { useLauncherIntro } from '../unified-intro/launcher-intro'
import { LazySetupScriptPromptCard } from './LazySetupScriptPromptCard'
import { invalidateCachedSetupScriptPromptState } from './setup-script-prompt-inspection-cache'

const REPO: Repo = {
  id: 'repo-1',
  path: '/tmp/repo-1',
  displayName: 'repo-1',
  badgeColor: '#3b82f6',
  addedAt: 1
}

const makeWorktree = (path: string, isMainWorktree: boolean): Worktree => ({
  id: `${REPO.id}::${path}`,
  repoId: REPO.id,
  displayName: isMainWorktree ? 'main' : 'feature',
  comment: '',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: isMainWorktree ? 0 : 1,
  lastActivityAt: 1,
  path,
  head: 'abc1234',
  branch: isMainWorktree ? 'refs/heads/main' : 'refs/heads/feature',
  isBare: false,
  isMainWorktree
})

const MAIN_WORKTREE = makeWorktree('/tmp/repo-1', true)
const LINKED_WORKTREE = makeWorktree('/tmp/repo-1-feature', false)
const INITIAL_STORE = useAppStore.getState()

let reinspected: ReturnType<typeof Promise.withResolvers<void>> | null = null

beforeEach(() => {
  reinspected = null
  invalidateCachedSetupScriptPromptState(getRepoHostIdentity(REPO))
  useCornerCards.setState(useCornerCards.getInitialState())
  useLauncherIntro.setState(useLauncherIntro.getInitialState())
  vi.stubGlobal('api', {
    hooks: {
      check: async () => ({ status: 'ok', hasHooks: false, hooks: null, mayNeedUpdate: false }),
      inspectSetupScriptImports: async () => {
        reinspected?.resolve()
        return [
          {
            provider: 'package-manager',
            label: 'pnpm',
            files: ['pnpm-lock.yaml'],
            setup: 'pnpm install'
          }
        ]
      }
    }
  })
  useAppStore.setState({
    sidebarOpen: true,
    repos: [REPO],
    activeRepoId: REPO.id,
    activeWorktreeId: LINKED_WORKTREE.id,
    worktreesByRepo: { [REPO.id]: [MAIN_WORKTREE, LINKED_WORKTREE] },
    setupScriptPromptDismissedRepoIds: [],
    ephemeralVmRuntimesByWorkspaceId: {},
    settings: getDefaultSettings('/home/test')
  })
})

afterEach(() => {
  reinspected = null
  cleanup()
  invalidateCachedSetupScriptPromptState(getRepoHostIdentity(REPO))
  useCornerCards.setState(useCornerCards.getInitialState())
  useLauncherIntro.setState(useLauncherIntro.getInitialState())
  useAppStore.setState(INITIAL_STORE)
  vi.unstubAllGlobals()
})

it('preserves unsaved detected setup edits when the unified sidebar corner offer appears, dismisses, or runs its walkthrough', async () => {
  render(createElement(TooltipProvider, null, createElement(LazySetupScriptPromptCard)))

  const textarea = await screen.findByLabelText<HTMLTextAreaElement>('Detected setup script')
  expect(textarea.value).toBe('pnpm install')

  fireEvent.change(textarea, { target: { value: 'pnpm install --frozen-lockfile' } })
  expect(textarea.value).toBe('pnpm install --frozen-lockfile')

  // Idle timer grants the bottom-right corner card its turn.
  act(() => {
    useCornerCards.setState({
      current: 'unified-sidebar-intro',
      waiting: new Set(['unified-sidebar-intro']),
      orcaUpdateShowing: false
    })
  })
  expect(screen.getByLabelText<HTMLTextAreaElement>('Detected setup script').value).toBe(
    'pnpm install --frozen-lockfile'
  )

  // Clicking Not now toggles saving and updates settings without dropping the draft.
  act(() => {
    useLauncherIntro.setState({ saving: true })
  })
  expect(screen.getByLabelText<HTMLTextAreaElement>('Detected setup script').value).toBe(
    'pnpm install --frozen-lockfile'
  )
  const nextReinspection = Promise.withResolvers<void>()
  reinspected = nextReinspection
  act(() => {
    useAppStore.setState({
      settings: { ...getDefaultSettings('/home/test'), unifiedSidebarIntro: 'dismissed' }
    })
    useCornerCards.setState({ current: null, waiting: new Set(), orcaUpdateShowing: false })
    useLauncherIntro.setState({ saving: false })
  })
  await act(async () => {
    await nextReinspection.promise
    await new Promise<void>((resolve) => setTimeout(resolve, 0))
  })
  expect(screen.getByLabelText<HTMLTextAreaElement>('Detected setup script').value).toBe(
    'pnpm install --frozen-lockfile'
  )

  // Active sidebar walkthrough hides the card over the list, then restores the unsaved draft.
  act(() => {
    useLauncherIntro.setState({ open: true })
  })
  expect(screen.queryByLabelText('Detected setup script')).toBeNull()
  act(() => {
    useLauncherIntro.setState({ open: false, outro: true })
  })
  expect(screen.queryByLabelText('Detected setup script')).toBeNull()
  act(() => {
    useLauncherIntro.setState({ outro: false })
  })
  expect((await screen.findByLabelText<HTMLTextAreaElement>('Detected setup script')).value).toBe(
    'pnpm install --frozen-lockfile'
  )
})

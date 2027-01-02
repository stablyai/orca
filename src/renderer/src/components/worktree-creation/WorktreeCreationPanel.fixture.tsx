import { defineFixture } from '../../component-fixtures/component-fixture'
import type { PendingWorktreeCreation } from '@/lib/workspace/creation/pending-worktree-creation'
import WorktreeCreationPanel from './WorktreeCreationPanel'

const CREATION_ID = 'fixture-creation'

// One directory name with no break points.
const LONG_GIT_DIR = '/Users/alex/src/billingreconciliationworkerinvoiceexportsnapshotarchive2026q4'

const entry: PendingWorktreeCreation = {
  creationId: CREATION_ID,
  phase: 'creating',
  status: 'error',
  startedAt: Date.now() - 4_000,
  indeterminate: false,
  loaderVisible: true,
  error: `${LONG_GIT_DIR} is not a Git directory`,
  request: {
    repoId: 'fixture-repo',
    name: 'ui-fixes',
    setupDecision: 'inherit',
    agent: null,
    pendingFirstAgentMessageRename: false,
    note: '',
    startupPlan: null,
    quickPrompt: '',
    quickTelemetry: null
  }
}

export const longGitDirectoryError = defineFixture({
  width: 360,
  store: { pendingWorktreeCreations: { [CREATION_ID]: entry } },
  render: () => (
    <div className="relative h-40 w-full bg-background">
      <WorktreeCreationPanel creationId={CREATION_ID} />
    </div>
  ),
  interact: (frame) => {
    const error = [...frame.querySelectorAll('span')].find((node) =>
      node.textContent?.includes('billingreconciliationworker')
    )
    const pane = frame.querySelector('[data-pane-card]')
    if (!(error instanceof HTMLElement) || !(pane instanceof HTMLElement)) {
      throw new Error('worktree creation error did not render')
    }
    if (error.scrollWidth > pane.clientWidth + 1) {
      throw new Error(
        `worktree creation error overflows the pane: ${error.scrollWidth}/${pane.clientWidth}px`
      )
    }
  }
})

export const setupDecisionRequired = defineFixture({
  width: 720,
  store: {
    pendingWorktreeCreations: {
      [CREATION_ID]: { ...entry, error: 'Setup decision required for this repository' }
    }
  },
  render: () => (
    <div className="relative h-40 w-full bg-background">
      <WorktreeCreationPanel creationId={CREATION_ID} />
    </div>
  )
})

function mayExist(width: number, note: string) {
  return defineFixture({
    width,
    store: {
      pendingWorktreeCreations: {
        [CREATION_ID]: {
          ...entry,
          outcomeUnknown: true,
          error:
            'This workspace may have been created. Check your workspaces before creating another.',
          request: { ...entry.request, agent: 'claude', note }
        }
      }
    },
    render: () => (
      <div className="relative h-72 w-full bg-background">
        <WorktreeCreationPanel creationId={CREATION_ID} />
      </div>
    )
  })
}

const SHORT_NOTE = 'Fix the login redirect.\n\nKeep the old session cookie working.'

export const workspaceMayExist = mayExist(720, SHORT_NOTE)

export const workspaceMayExistLongNote = mayExist(
  360,
  `${SHORT_NOTE}\n${Array.from({ length: 20 }, (_, step) => `${step + 1}. Check /accounts/region-${step + 1}/sign-in/callback/after/redirect and its error page.`).join('\n')}`
)

const checkout: PendingWorktreeCreation = {
  ...entry,
  status: 'creating',
  phaseLog: [
    { phase: 'fetching', at: entry.startedAt },
    { phase: 'creating', at: entry.startedAt + 1_000 }
  ],
  error: undefined,
  checkoutProgress: { percent: 42, completed: 840, total: 2_000 },
  request: {
    ...entry.request,
    name: 'fix-login-redirect',
    agent: 'claude',
    agentLaunchRoute: 'terminal-tui',
    canSwitchToChat: true
  }
}

export const terminalWithChat = defineFixture({
  width: 720,
  store: { pendingWorktreeCreations: { [CREATION_ID]: checkout } },
  render: () => (
    <div className="relative h-[460px] w-full bg-background">
      <WorktreeCreationPanel creationId={CREATION_ID} />
    </div>
  )
})

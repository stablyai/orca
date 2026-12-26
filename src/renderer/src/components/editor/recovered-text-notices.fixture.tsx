import { useEffect } from 'react'
import { toast } from 'sonner'
import { defineFixture } from '@/component-fixtures/component-fixture'
import { showTextsOpenedOutOfView } from '@/lib/editor/unsaved-files/text-opened-out-of-view-notice'
import { offerTextsWaitingForServers } from '@/lib/editor/unsaved-files/text-waiting-for-server-notice'
import { signalWorkspaceActivation } from '@/lib/workspace/activation/workspace-activation-signal'
import { runtimeEnvironment } from '@/runtime/workspace-layout/server/testing/server-layout-frames.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { Toaster } from '../ui/sonner'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { PersistedOpenFile } from '../../../../shared/workspace-session/workspace-session-state-types'

const UBUNTU: ExecutionHostId = 'runtime:ubuntu'
const project = (id: string, displayName: string, executionHostId: ExecutionHostId) => ({
  id,
  path: `/${id}`,
  displayName,
  badgeColor: 'blue',
  addedAt: 0,
  executionHostId
})
const workspace = (repoId: string, path: string, hostId: ExecutionHostId) =>
  makeWorktree({ id: `${repoId}::${path}`, repoId, path, hostId, displayName: path.slice(1) })
const text = (name: string): PersistedOpenFile => ({
  filePath: `/home/alex/ledger/${name}`,
  relativePath: name,
  worktreeId: 'ledger::/fix-invoice-rounding',
  language: 'markdown',
  dirtyDraftContent: name,
  runtimeEnvironmentId: 'ubuntu'
})
const TEXTS = ['notes.md', 'invoice-rounding.test.ts', 'README.md', 'todo.md', 'plan.md'].map(text)

const store = {
  repos: [project('ledger', 'ledger', UBUNTU), project('website', 'website', 'local')],
  worktreesByRepo: {
    ledger: [workspace('ledger', '/fix-invoice-rounding', UBUNTU)],
    website: [workspace('website', '/main', 'local')]
  },
  runtimeEnvironments: [{ ...runtimeEnvironment('ubuntu', 'r1', 1), name: 'Ubuntu-24.04' }],
  runtimeStatusByEnvironmentId: new Map([['ubuntu', { status: null, checkedAt: 1 }]]),
  strandedEditorDrafts: { 'ledger::/fix-invoice-rounding': TEXTS },
  activeWorktreeId: 'website::/main',
  activeWorkspaceExecutionHostId: 'local' as const
}

const OFFSET = { top: '40px', left: '24px' }

function NoticeStage({ show }: { show: () => void }): React.JSX.Element {
  useEffect(() => {
    show()
    return () => {
      toast.dismiss()
    }
  }, [show])
  return (
    <>
      <div className="h-[220px]" />
      <Toaster
        position="top-left"
        offset={OFFSET}
        mobileOffset={OFFSET}
        closeButton
        toastOptions={{ className: 'font-sans text-sm' }}
      />
    </>
  )
}

const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 600))

function showWaiting(): void {
  offerTextsWaitingForServers()
  signalWorkspaceActivation('ledger::/fix-invoice-rounding')
}

export const waitingForHost = defineFixture({
  width: 480,
  store,
  render: () => <NoticeStage show={showWaiting} />,
  interact: settled
})

export const waitingWithActiveHostOff = defineFixture({
  width: 480,
  store: {
    ...store,
    activeWorktreeId: 'ledger::/fix-invoice-rounding',
    activeWorkspaceExecutionHostId: UBUNTU
  },
  render: () => <NoticeStage show={showWaiting} />,
  interact: settled
})

function showOpened(): void {
  const [draft] = TEXTS
  showTextsOpenedOutOfView(
    [{ worktreeId: draft.worktreeId, draft }],
    new Map([[draft, 'recovered']])
  )
}

export const openedOutOfView = defineFixture({
  width: 480,
  store: {
    ...store,
    openFiles: [
      {
        id: 'recovered',
        filePath: '/home/alex/ledger/recovered.md',
        relativePath: 'recovered.md',
        worktreeId: 'ledger::/fix-invoice-rounding',
        language: 'markdown',
        isDirty: true,
        mode: 'edit' as const,
        runtimeEnvironmentId: 'ubuntu'
      }
    ]
  },
  render: () => <NoticeStage show={showOpened} />,
  interact: settled
})

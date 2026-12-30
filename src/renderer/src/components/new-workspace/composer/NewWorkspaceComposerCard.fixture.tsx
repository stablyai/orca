import { PendingWorkspaceEmojiShortcodes } from '@/lib/workspace/display/pending-workspace-emoji-shortcodes'
import React, { useState } from 'react'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { sparsePresetCacheKey } from '@/store/slices/worktrees/create/sparse-presets'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { SparsePreset } from '../../../../../shared/worktree/create-types'
import type { SetupConfig } from '../../../../../shared/workspace-setup/hooks/orca-hook-setup-config'
import type { SetupAgentStartupPolicy } from '../../../../../shared/workspace-setup/orca-yaml-hook-types'
import NewWorkspaceComposerCard from './NewWorkspaceComposerCard'
import type { ComposerSetupFailure } from './new-workspace-composer-card-props'
import {
  formatWorkspaceCreateError,
  type WorkspaceCreateErrorDisplay
} from '../../../lib/workspace/creation/workspace-create-error-format'

const REPO: Repo = {
  id: 'orca-fixture-repo',
  path: '/src/orca',
  displayName: 'orca',
  badgeColor: 'var(--muted-foreground)',
  addedAt: 0
}

const LONG_REPO: Repo = {
  id: 'orca-fixture-repo-long',
  path: '/src/platform-monorepo-workspace-orchestration-service',
  displayName: 'platform-monorepo-workspace-orchestration-service',
  badgeColor: 'var(--muted-foreground)',
  addedAt: 0
}

function makeWorktrees(repoId: string, count: number): Worktree[] {
  return Array.from({ length: count }, (_, idx) => {
    const num = String(idx + 1).padStart(2, '0')
    const name = `worktree-task-${num}`
    return {
      id: `${repoId}::/src/${name}`,
      instanceId: `inst-${num}`,
      repoId,
      hostId: 'local',
      path: `/src/${name}`,
      branch: `refs/heads/feat/${name}`,
      head: 'abc123',
      isBare: false,
      isMainWorktree: false,
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      isArchived: false,
      comment: '',
      isUnread: false,
      isPinned: false,
      displayName: name,
      sortOrder: idx,
      lastActivityAt: 0
    }
  })
}

function makePresets(repoId: string, count: number): SparsePreset[] {
  return Array.from({ length: count }, (_, idx) => {
    const num = String(idx + 1).padStart(2, '0')
    return {
      id: `preset-${num}`,
      repoId,
      name: `preset-workspace-${num}`,
      directories: [`packages/pkg-${num}`, `apps/service-${num}`],
      createdAt: 0,
      updatedAt: 0
    }
  })
}

const SETUP_CONFIG: SetupConfig = {
  kind: 'setup',
  source: 'yaml',
  command:
    'pnpm install --frozen-lockfile --prefer-offline\npnpm --filter @orca/shared build --mode=production'
}

const SETUP_FAILURE: ComposerSetupFailure = {
  exitCode: 1,
  errorOutput:
    'ERR_PNPM_FETCH_404 GET https://registry.npmjs.org/@internal/very-long-package-name-for-wrapping-check-2026: Not Found - 404'
}

const WORKTREES_32 = makeWorktrees(REPO.id, 32)
const PRESETS_32 = makePresets(REPO.id, 32)
const LONG_PRESETS_32 = makePresets(LONG_REPO.id, 32)

function ComposerDialogHarness({
  repo = REPO,
  initialAdvancedOpen = true,
  initialSetupDecision = 'run',
  initialBranch = '',
  initialNote = '',
  initialParentId = null,
  setupFailure = null,
  createError = null,
  projectError = null,
  presets = PRESETS_32
}: {
  repo?: Repo
  initialAdvancedOpen?: boolean
  initialSetupDecision?: 'run' | 'skip'
  initialBranch?: string
  initialNote?: string
  initialParentId?: string | null
  setupFailure?: ComposerSetupFailure | null
  createError?: WorkspaceCreateErrorDisplay | null
  projectError?: string | null
  presets?: SparsePreset[]
}): React.JSX.Element {
  const [name, setName] = useState('')
  const [advancedOpen, setAdvancedOpen] = useState(initialAdvancedOpen)
  const [branch, setBranch] = useState<string | undefined>(initialBranch)
  const [parentWorktreeId, setParentWorktreeId] = useState<string | null>(initialParentId)
  const [note, setNote] = useState(initialNote)
  const [setupDecision, setSetupDecision] = useState<'run' | 'skip'>(initialSetupDecision)
  const [startupPolicy, setStartupPolicy] = useState<SetupAgentStartupPolicy>('start-immediately')
  const [sparseSelectedPresetId, setSparseSelectedPresetId] = useState<string | null>(null)
  const [pendingEmojiShortcodes] = useState(() => new PendingWorkspaceEmojiShortcodes())
  const [createMultiple, setCreateMultiple] = useState(false)

  return (
    <div
      data-slot="dialog-content"
      className="flex max-h-[min(85vh,720px)] w-full flex-col gap-4 overflow-hidden rounded-lg border border-floating-border bg-dialog-surface p-6 text-foreground shadow-lg"
    >
      <div className="flex shrink-0 flex-col gap-1">
        <h2 className="text-base font-semibold">Create worktree</h2>
      </div>
      <ConfirmationDialogProvider>
        <NewWorkspaceComposerCard
          contentClassName="-mx-2 flex-1 overflow-y-auto px-2 pb-1 scrollbar-sleek"
          quickAgent={null}
          onQuickAgentChange={() => {}}
          defaultTuiAgent={null}
          onSetDefaultAgent={() => {}}
          eligibleRepos={[repo]}
          selectedRepo={repo}
          repoId={repo.id}
          selectedProjectId={repo.id}
          selectedRepoIsGit
          repoBackedSourcesDisabled
          onRepoChange={() => {}}
          onProjectChange={() => {}}
          primaryActionLabel="Create worktree"
          name={name}
          onNameValueChange={setName}
          pendingEmojiShortcodes={pendingEmojiShortcodes}
          branchNameOverride={branch}
          onBranchNameOverrideChange={setBranch}
          baseBranch="origin/main"
          parentWorktreeId={parentWorktreeId}
          onParentWorktreeIdChange={setParentWorktreeId}
          selectedRepoExecutionHostId="local"
          selectedRepoProjectId={repo.id}
          onSmartGitHubItemSelect={() => {}}
          onSmartGitLabItemSelect={() => {}}
          onSmartBranchSelect={() => {}}
          onSmartLinearIssueSelect={() => {}}
          smartNameSelection={null}
          onClearSmartNameSelection={() => {}}
          canReuseSelectedBranch={false}
          reuseSelectedBranch={false}
          onReuseSelectedBranchChange={() => {}}
          showCreateMultiple
          createMultiple={createMultiple}
          onCreateMultipleChange={setCreateMultiple}
          forkPushWarning={null}
          detectedAgentIds={new Set()}
          onOpenAgentSettings={() => {}}
          advancedOpen={advancedOpen}
          setupChoiceRevealRequest={0}
          onSetupChoiceRevealed={() => {}}
          onToggleAdvanced={() => setAdvancedOpen((open) => !open)}
          createDisabled={false}
          projectError={projectError}
          creating={false}
          onCreate={() => {}}
          note={note}
          onNoteChange={setNote}
          setupConfig={SETUP_CONFIG}
          setupFailure={setupFailure}
          requiresExplicitSetupChoice={false}
          setupDecision={setupDecision}
          onSetupDecisionChange={setSetupDecision}
          setupAgentStartupPolicy={startupPolicy}
          onSetupAgentStartupPolicyChange={setStartupPolicy}
          shouldWaitForSetupCheck={false}
          resolvedSetupDecision={setupDecision}
          createError={createError}
          selectedRepoConnectionId={null}
          selectedRepoSshStatus={null}
          selectedRepoRequiresConnection={false}
          selectedRepoConnectInProgress={false}
          onConnectSelectedRepo={async () => {}}
          canUseSparseCheckout
          sparsePresets={presets}
          sparseSelectedPresetId={sparseSelectedPresetId}
          onSparseSelectPreset={(preset) => setSparseSelectedPresetId(preset?.id ?? null)}
        />
      </ConfirmationDialogProvider>
    </div>
  )
}

export const advancedExpandedWide = defineFixture({
  width: 512,
  store: {
    repos: [REPO],
    worktreesByRepo: { [REPO.id]: WORKTREES_32 },
    sparsePresetsByRepo: { [sparsePresetCacheKey(REPO.id, 'local')]: PRESETS_32 },
    sparsePresetsLoadStatusByRepo: { [sparsePresetCacheKey(REPO.id, 'local')]: 'loaded' }
  },
  render: () => <ComposerDialogHarness />
})

export const advancedCollapsedFailed = defineFixture({
  width: 512,
  store: {
    repos: [REPO],
    worktreesByRepo: { [REPO.id]: WORKTREES_32 },
    sparsePresetsByRepo: { [sparsePresetCacheKey(REPO.id, 'local')]: PRESETS_32 },
    sparsePresetsLoadStatusByRepo: { [sparsePresetCacheKey(REPO.id, 'local')]: 'loaded' }
  },
  render: () => <ComposerDialogHarness initialAdvancedOpen={false} setupFailure={SETUP_FAILURE} />
})

export const advancedWorstCaseNarrow = defineFixture({
  width: 360,
  store: {
    repos: [LONG_REPO],
    worktreesByRepo: { [LONG_REPO.id]: makeWorktrees(LONG_REPO.id, 32) },
    sparsePresetsByRepo: { [sparsePresetCacheKey(LONG_REPO.id, 'local')]: LONG_PRESETS_32 },
    sparsePresetsLoadStatusByRepo: { [sparsePresetCacheKey(LONG_REPO.id, 'local')]: 'loaded' }
  },
  render: () => (
    <ComposerDialogHarness
      repo={LONG_REPO}
      presets={LONG_PRESETS_32}
      initialBranch="feat/very-long-branch-name-override-with-extra-segments-2026"
      initialNote="Long workspace note to verify wrapping and dialog vertical scrolling at 360px."
      setupFailure={SETUP_FAILURE}
    />
  ),
  interact: async (frame) => {
    const detailsBtn = Array.from(frame.querySelectorAll('button')).find((btn) =>
      btn.textContent?.includes('Show details')
    )
    detailsBtn?.click()
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
})

export const longErrorPathsNarrow = defineFixture({
  width: 360,
  store: {
    repos: [LONG_REPO],
    worktreesByRepo: { [LONG_REPO.id]: makeWorktrees(LONG_REPO.id, 4) },
    sparsePresetsByRepo: { [sparsePresetCacheKey(LONG_REPO.id, 'local')]: LONG_PRESETS_32 },
    sparsePresetsLoadStatusByRepo: { [sparsePresetCacheKey(LONG_REPO.id, 'local')]: 'loaded' }
  },
  render: () => (
    <ComposerDialogHarness
      repo={LONG_REPO}
      presets={LONG_PRESETS_32}
      projectError="Folder not found. Orca cannot find /src/platform_monorepo_workspace_orchestration_service/packages/service_with_a_very_long_directory_name_without_break_points. Remove and re-import this folder workspace."
      createError={formatWorkspaceCreateError(
        new Error(
          "ENOENT: no such file or directory, mkdir '/src/platform_monorepo_workspace_orchestration_service/worktrees/feature_very_long_directory_name_without_break_points'"
        )
      )}
    />
  )
})

export const nestUnderPicker32Items = defineFixture({
  width: 392,
  store: {
    repos: [REPO],
    worktreesByRepo: { [REPO.id]: WORKTREES_32 },
    sparsePresetsByRepo: { [sparsePresetCacheKey(REPO.id, 'local')]: PRESETS_32 },
    sparsePresetsLoadStatusByRepo: { [sparsePresetCacheKey(REPO.id, 'local')]: 'loaded' }
  },
  render: () => <ComposerDialogHarness initialNote="Check 32-item picker" />,
  interact: async (frame) => {
    await new Promise((resolve) => setTimeout(resolve, 200))
    const trigger = frame.querySelector<HTMLElement>('button[aria-haspopup="listbox"]')
    trigger?.click()
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
})

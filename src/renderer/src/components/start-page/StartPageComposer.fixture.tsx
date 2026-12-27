import { useId, useState } from 'react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import { PendingWorkspaceEmojiShortcodes } from '@/lib/workspace/display/pending-workspace-emoji-shortcodes'
import { formatWorkspaceCreateError } from '@/lib/workspace/creation/workspace-create-error-format'
import NewWorkspaceComposerCard from '../new-workspace/composer/NewWorkspaceComposerCard'
import type { NewWorkspaceComposerCardProps } from '../new-workspace/composer/new-workspace-composer-card-props'
import type { StartPageComposerProps } from './start-page-composer-props'
import { START_PAGE_DRAFT_SCOPE_PREFIX } from '#shared/native-chat/input/drafts/draft-namespace'
import { imageReferenceToken } from '#shared/native-chat/attachments/native-chat-image-reference'
import { updateNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { StartPageTaskBox } from './StartPageTaskBox'
import { useStartPageTask } from './use-start-page-task'
import { CONTACTS, ITEMS, SHOT } from './start-page-fixture-data'
import type { StartPageContact } from './use-start-page-contacts'
import { StartPagePlacementChip } from './StartPagePlacementChip'

const REPO: Repo = {
  id: 'fixture-shop',
  path: '/src/shop',
  displayName: 'shop',
  badgeColor: '#7c3aed',
  addedAt: 0
}

function workspace(name: string, isMainWorktree: boolean): Worktree {
  return {
    id: `${REPO.id}::/src/${name}`,
    instanceId: name,
    repoId: REPO.id,
    hostId: 'local',
    path: `/src/${name}`,
    branch: `refs/heads/${name}`,
    head: 'abc123',
    isBare: false,
    isMainWorktree,
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    isArchived: false,
    comment: '',
    isUnread: false,
    isPinned: false,
    displayName: name,
    sortOrder: 0,
    lastActivityAt: 0
  }
}

const MAIN = workspace('main', true)
const WORKSPACES = [
  MAIN,
  workspace('checkout-flow', false),
  workspace('docs-refresh', false),
  workspace('search-index', false)
]
const noop = (): void => {}
const DETECTION = {
  detectedIds: ['claude' as const, 'codex' as const],
  isLoading: false,
  detectionFailed: false,
  isRefreshing: false,
  needsServerUpdate: false,
  refresh: async () => []
}

function StartPage({
  on = null,
  agent = 'claude',
  initialTask = '',
  initialReuse = true,
  withImage = false,
  initialContact = null,
  page,
  ...card
}: {
  on?: Worktree | null
  agent?: NewWorkspaceComposerCardProps['quickAgent']
  initialTask?: string
  initialReuse?: boolean
  withImage?: boolean
  initialContact?: StartPageContact | null
  page?: Partial<StartPageComposerProps>
} & Partial<NewWorkspaceComposerCardProps>): React.JSX.Element {
  const [name, setName] = useState('')
  const [contact, setContact] = useState(initialContact)
  const draftScopeKey = `${START_PAGE_DRAFT_SCOPE_PREFIX}${useId()}`
  // Written before the box mounts, as a draft that comes back.
  useState(() => {
    if (withImage) {
      updateNativeChatComposerDraft(
        draftScopeKey,
        {
          text: `${TASK} ${imageReferenceToken('shot')} `,
          images: [{ id: 'shot', path: '/tmp/cart.png' }]
        },
        'immediate'
      )
    }
  })
  const task = useStartPageTask(draftScopeKey, initialTask)
  const [command, setCommand] = useState('')
  const [reuse, setReuse] = useState(initialReuse)
  const [branch, setBranch] = useState<string | undefined>()
  const [emoji] = useState(() => new PendingWorkspaceEmojiShortcodes())
  return (
    <div className="bg-background p-4">
      <NewWorkspaceComposerCard
        startPage={{
          startsThread: on !== null,
          fullPage: false,
          starting: false,
          prompt: { value: task.text, onChange: noop },
          task: {
            render: (props) => <StartPageTaskBox {...props} draftScopeKey={draftScopeKey} />,
            box: task.box,
            hasTask: task.hasTask,
            worktreeId: undefined,
            holdsFiles: true
          },
          command: { value: command, onChange: setCommand },
          modelPill: agent ? { model: 'Opus 5.5', options: 'High' } : undefined,
          sourceRequest: 0,
          showsName: Boolean(card.smartNameSelection),
          showsHost: false,
          source: { linked: Boolean(card.smartNameSelection), browse: noop, cancel: null },
          noProject: { selected: false, onSelect: noop },
          contacts: {
            offered: true,
            list: CONTACTS,
            pickedKey: contact?.key ?? null,
            onPick: setContact
          },
          contact: contact && { name: contact.name, agent: 'claude', unavailable: false },
          placement: (
            <StartPagePlacementChip
              value={on}
              workspaces={WORKSPACES}
              isGit
              lastUsed={WORKSPACES[1]}
              onChange={noop}
              onName={noop}
              onBrowseSources={noop}
              onOpenOptions={noop}
            />
          ),
          ...page
        }}
        quickAgent={agent}
        onQuickAgentChange={noop}
        defaultTuiAgent={null}
        onSetDefaultAgent={noop}
        agentSurfaceRows={{
          model: {
            state: 'settled',
            rows: [
              { kind: 'cli', agent: 'claude', chat: true },
              { kind: 'cli', agent: 'codex', chat: true }
            ],
            detection: DETECTION
          },
          selection: { ready: true, cli: false, choice: undefined },
          surface: undefined,
          contextKey: undefined,
          onPick: noop
        }}
        eligibleRepos={[REPO]}
        selectedRepo={REPO}
        repoId={REPO.id}
        projectOptions={[
          {
            kind: 'project',
            id: REPO.id,
            projectId: REPO.id,
            displayName: REPO.displayName,
            badgeColor: REPO.badgeColor,
            repo: REPO,
            detail: 'Project'
          }
        ]}
        selectedProjectId={REPO.id}
        selectedRepoIsGit
        onRepoChange={noop}
        onProjectChange={noop}
        primaryActionLabel="Create worktree"
        name={name}
        onNameValueChange={setName}
        pendingEmojiShortcodes={emoji}
        branchNameOverride={branch}
        onBranchNameOverrideChange={setBranch}
        onBaseBranchChange={noop}
        selectedRepoExecutionHostId="local"
        selectedRepoProjectId={REPO.id}
        onSmartGitHubItemSelect={noop}
        onSmartGitLabItemSelect={noop}
        onSmartBranchSelect={noop}
        onSmartLinearIssueSelect={noop}
        smartNameSelection={null}
        onClearSmartNameSelection={noop}
        canReuseSelectedBranch={false}
        reuseSelectedBranch={reuse}
        onReuseSelectedBranchChange={setReuse}
        forkPushWarning={null}
        detectedAgentIds={new Set(['claude', 'codex'])}
        onOpenAgentSettings={noop}
        advancedOpen={false}
        setupChoiceRevealRequest={0}
        onSetupChoiceRevealed={noop}
        onToggleAdvanced={noop}
        createDisabled={false}
        projectError={null}
        creating={false}
        onCreate={noop}
        note=""
        onNoteChange={noop}
        setupConfig={null}
        requiresExplicitSetupChoice={false}
        setupDecision={null}
        onSetupDecisionChange={noop}
        setupAgentStartupPolicy="start-immediately"
        onSetupAgentStartupPolicyChange={noop}
        shouldWaitForSetupCheck={false}
        resolvedSetupDecision={null}
        createError={null}
        selectedRepoConnectionId={null}
        selectedRepoSshStatus={null}
        selectedRepoRequiresConnection={false}
        selectedRepoConnectInProgress={false}
        onConnectSelectedRepo={async () => {}}
        canUseSparseCheckout
        sparsePresets={[]}
        sparseSelectedPresetId={null}
        onSparseSelectPreset={noop}
        {...card}
      />
    </div>
  )
}

const FRAME = {
  width: 768,
  store: {
    repos: [REPO],
    worktreesByRepo: { [REPO.id]: WORKSPACES },
    sparsePresetsByRepo: { [REPO.id]: [] },
    sparsePresetsLoadStatusByRepo: { [REPO.id]: 'loaded' as const },
    fetchWorkItems: async () => ITEMS
  },
  setup: () => {
    window.api.repos.searchBaseRefDetails = async () => [
      { refName: 'refs/heads/feature/login', localBranchName: 'feature/login' }
    ]
  }
}
const TASK = 'Fix the cart badge'
const BUILD_BOX: NewWorkspaceComposerCardProps['projectHostSetupOptions'] = [
  {
    id: 'fixture-box',
    kind: 'ready',
    projectId: REPO.id,
    hostId: 'ssh:build-box',
    repoId: REPO.id,
    label: 'build-box',
    detail: '/srv/shop',
    path: '/srv/shop'
  }
]
const ON_BUILD_BOX: Partial<NewWorkspaceComposerCardProps> = {
  projectHostSetupOptions: BUILD_BOX,
  selectedProjectHostSetupId: 'fixture-box',
  selectedRepoExecutionHostId: 'ssh:build-box'
}
const PICKED_BRANCH: Partial<NewWorkspaceComposerCardProps> = {
  smartNameSelection: { kind: 'branch', label: 'feature/login' },
  baseBranch: 'feature/login',
  reuseEligibleBranch: 'feature/login',
  canReuseSelectedBranch: true
}

export const newWorkspace = defineFixture({ ...FRAME, render: () => <StartPage /> })
export const newWorkspaceTyped = defineFixture({
  ...FRAME,
  render: () => <StartPage initialTask={TASK} />
})
export const noProject = defineFixture({
  ...FRAME,
  render: () => (
    <StartPage
      page={{
        startsThread: true,
        placement: null,
        source: null,
        noProject: { selected: true, onSelect: noop }
      }}
    />
  )
})
const openWhere = async (keys: () => void = noop): Promise<void> => {
  document.querySelector<HTMLElement>('[aria-label^="Where:"]')?.click()
  await new Promise((resolve) => setTimeout(resolve, 200))
  keys()
  await new Promise((resolve) => setTimeout(resolve, 200))
}
export const lastWorkspaceOpen = defineFixture({
  ...FRAME,
  render: () => (
    <div className="min-h-[460px]">
      <StartPage on={WORKSPACES[1]} page={{ showsHost: true }} {...ON_BUILD_BOX} />
    </div>
  ),
  interact: () => openWhere()
})
export const otherWorkspaces = defineFixture({
  ...FRAME,
  render: () => (
    <div className="min-h-[420px]">
      <StartPage on={WORKSPACES[1]} />
    </div>
  ),
  interact: () =>
    openWhere(() =>
      [...document.querySelectorAll<HTMLElement>('[cmdk-item]')]
        .find((row) => row.textContent === 'Other workspaces')
        ?.click()
    )
})
export const narrowHost = defineFixture({
  ...FRAME,
  width: 332,
  render: () => <StartPage on={WORKSPACES[1]} page={{ showsHost: true }} {...ON_BUILD_BOX} />
})
export const changed = defineFixture({
  ...FRAME,
  render: () => (
    <StartPage
      initialTask={TASK}
      baseBranch="origin/release/2.4"
      note="Ship with 2.4.1"
      page={{ showsHost: true }}
      {...ON_BUILD_BOX}
    />
  )
})
export const whereSearch = defineFixture({
  ...FRAME,
  render: () => (
    <div className="min-h-[420px]">
      <StartPage />
    </div>
  ),
  interact: async () => {
    document.querySelector<HTMLElement>('[aria-label="Where: New workspace"]')?.click()
    await new Promise((resolve) => setTimeout(resolve, 200))
    const input = document.querySelector<HTMLInputElement>('[cmdk-input]')
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'docs')
    input?.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
})
export const newWorktree = defineFixture({
  ...FRAME,
  render: () => <StartPage initialTask={TASK} page={{ fullPage: true }} />
})
export const newWorktreeTerminal = defineFixture({
  ...FRAME,
  render: () => <StartPage agent={null} page={{ fullPage: true }} />
})
export const withImage = defineFixture({
  ...FRAME,
  setup: () => {
    FRAME.setup()
    window.api.fs.readFile = async () => ({
      content: SHOT,
      isBinary: true,
      isImage: true,
      mimeType: 'image/svg+xml'
    })
  },
  render: () => <StartPage withImage />
})
export const projectsOpen = defineFixture({
  ...FRAME,
  render: () => (
    <div className="min-h-[420px]">
      <StartPage />
    </div>
  ),
  interact: async () => {
    document.querySelector<HTMLElement>('input[data-project-combobox-root]')?.click()
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
})
export const pickerOpen = defineFixture({
  ...FRAME,
  render: () => (
    <div className="min-h-[640px]">
      <StartPage initialTask={TASK} />
    </div>
  ),
  interact: async () => {
    document
      .querySelector('[data-agent-launch-picker-trigger]')
      ?.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })
      )
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
})
export const onMain = defineFixture({
  ...FRAME,
  render: () => <StartPage on={MAIN} initialTask={TASK} />
})
export const terminal = defineFixture({
  ...FRAME,
  render: () => <StartPage on={MAIN} agent={null} />
})
export const optionsOpen = defineFixture({
  ...FRAME,
  render: () => <StartPage advancedOpen onParentWorktreeIdChange={noop} />,
  // Nest under and Checkout load on their own.
  interact: () => new Promise((resolve) => setTimeout(resolve, 400))
})
export const branchChoice = defineFixture({
  ...FRAME,
  render: () => (
    <StartPage {...PICKED_BRANCH} onOpenSelectedBranchWorkspace={noop} initialTask={TASK} />
  )
})
export const newBranch = defineFixture({
  ...FRAME,
  render: () => <StartPage {...PICKED_BRANCH} initialReuse={false} initialTask={TASK} />
})
export const sourcesOpen = defineFixture({
  ...FRAME,
  render: () => (
    <div className="min-h-[420px]">
      <StartPage page={{ sourceRequest: 1, showsName: true }} />
    </div>
  ),
  interact: () => new Promise((resolve) => setTimeout(resolve, 800))
})
export const sourcesOpenNarrow = defineFixture({ ...sourcesOpen, width: 332 })
export const folder = defineFixture({
  ...FRAME,
  render: () => <StartPage selectedRepoIsGit={false} />
})
export const folderSourcesOpen = defineFixture({
  ...FRAME,
  render: () => (
    <div className="min-h-[300px]">
      <StartPage selectedRepoIsGit={false} page={{ sourceRequest: 1, showsName: true }} />
    </div>
  )
})
export const problems = defineFixture({
  ...FRAME,
  render: () => (
    <StartPage
      selectedRepoRequiresConnection
      selectedRepoConnectionId="fixture-ssh"
      selectedRepoSshStatus="disconnected"
      createDisabled
      createError={formatWorkspaceCreateError(
        new Error('Could not resolve a default base ref for this repository.')
      )}
    />
  )
})
export const narrow = defineFixture({
  ...FRAME,
  width: 332,
  render: () => <StartPage {...PICKED_BRANCH} initialReuse={false} initialTask={TASK} />
})
export const narrowName = defineFixture({ ...FRAME, width: 332, render: () => <StartPage /> })
export const agentMenu = defineFixture({
  ...FRAME,
  render: () => (
    <div className="min-h-[640px]">
      <StartPage />
    </div>
  ),
  interact: async () => {
    document
      .querySelector('[data-agent-launch-picker-trigger]')
      ?.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })
      )
    await new Promise((resolve) => setTimeout(resolve, 600))
  }
})
export const withBot = defineFixture({
  ...FRAME,
  render: () => (
    <StartPage initialContact={CONTACTS[0]} page={{ startsThread: true, source: null }} />
  )
})
export const withGroup = defineFixture({
  ...FRAME,
  render: () => (
    <StartPage
      initialContact={CONTACTS[3]}
      initialTask="What is left before we ship 2.4?"
      page={{ startsThread: true, source: null }}
    />
  )
})

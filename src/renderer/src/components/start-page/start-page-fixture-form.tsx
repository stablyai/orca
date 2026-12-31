import { useId, useMemo, useState } from 'react'
import type { Worktree } from '#shared/worktree/types'
import { PendingWorkspaceEmojiShortcodes } from '@/lib/workspace/display/pending-workspace-emoji-shortcodes'
import NewWorkspaceComposerCard from '../new-workspace/composer/NewWorkspaceComposerCard'
import type { NewWorkspaceComposerCardProps } from '../new-workspace/composer/new-workspace-composer-card-props'
import type {
  StartPageComposerProps,
  StartPageSourceMenuState
} from '@/lib/workspace/creation/start-page-composer-props'
import { linkedPromptSource, sourceTokenIndex } from '@/lib/workspace/creation/linked-prompt-source'
import { START_PAGE_DRAFT_SCOPE_PREFIX } from '#shared/native-chat/input/drafts/draft-namespace'
import { imageReferenceToken } from '#shared/native-chat/attachments/native-chat-image-reference'
import { updateNativeChatComposerDraft } from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { StartPageComposer } from './StartPageComposer'
import { StartPageTaskBox } from './StartPageTaskBox'
import { useStartPageTask, useStartPageTaskFact } from './use-start-page-task'
import { CONTACTS, ITEMS, REPO } from './start-page-fixture-data'
import type { StartPageContact } from '@/lib/workspace/creation/start-page-contact-pick'
import { StartPagePlacementChip } from './StartPagePlacementChip'

function workspace(name: string, isMainWorktree: boolean, minutesAgo = 0): Worktree {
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
    lastActivityAt: Date.now() - minutesAgo * 60_000
  }
}

export const MAIN = workspace('main', true)
export const WORKSPACES = [
  MAIN,
  workspace('checkout-flow', false, 4),
  workspace('docs-refresh', false, 50),
  workspace('search-index', false, 180)
]
export const MANY_WORKSPACES = [
  ...WORKSPACES,
  ...[
    'fix-connectors-say-so-when-a-long-approval-is-waiting',
    'ana/cart-badge',
    'ana/payment-retries',
    'ana/mobile-nav',
    'invoice-export',
    'dark-mode',
    'rate-limits',
    'onboarding-copy',
    'search-filters'
  ].map((name, index) => workspace(name, false, 60 * 24 * (index + 1)))
]
export const noop = (): void => {}
const DETECTION = {
  detectedIds: ['claude' as const, 'codex' as const],
  isLoading: false,
  detectionFailed: false,
  isRefreshing: false,
  needsServerUpdate: false,
  refresh: async () => []
}

export function StartPage({
  on = null,
  agent = 'claude',
  initialTask = '',
  initialReuse = true,
  withImage = false,
  initialContact = null,
  initialMenu = null,
  workspaces = WORKSPACES,
  page,
  ...card
}: {
  on?: Worktree | null
  agent?: NewWorkspaceComposerCardProps['quickAgent']
  initialTask?: string
  initialReuse?: boolean
  withImage?: boolean
  initialContact?: StartPageContact | null
  initialMenu?: StartPageSourceMenuState | null
  workspaces?: readonly Worktree[]
  page?: Partial<StartPageComposerProps>
} & Partial<NewWorkspaceComposerCardProps>): React.JSX.Element {
  const [name, setName] = useState('')
  const [place, setPlace] = useState(on)
  const [contact, setContact] = useState(initialContact)
  const [sourceMenu, setSourceMenu] = useState(initialMenu)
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
  const [selection, setSelection] = useState(card.smartNameSelection ?? null)
  const linked = useMemo(() => linkedPromptSource(selection), [selection])
  const namesLinked = useStartPageTaskFact(
    linked && draftScopeKey,
    ({ text }) => linked !== null && sourceTokenIndex(text, linked.token) !== -1
  )
  const [advancedOpen, setAdvancedOpen] = useState(card.advancedOpen ?? false)
  const [note, setNote] = useState(card.note ?? '')
  const [tags, setTags] = useState<string[]>([])
  const [tagDraft, setTagDraft] = useState('')
  const [command, setCommand] = useState('')
  const [reuse, setReuse] = useState(initialReuse)
  const [branch, setBranch] = useState<string | undefined>()
  const [emoji] = useState(() => new PendingWorkspaceEmojiShortcodes())
  return (
    <div data-start-page="" className="bg-background p-4">
      <NewWorkspaceComposerCard
        startPage={{
          Composer: StartPageComposer,
          draftScopeKey,
          startsThread: place !== null,
          threadListOnly: false,
          starting: false,
          uploading: false,
          prompt: { value: '', onChange: noop },
          task: {
            render: (props) => <StartPageTaskBox {...props} draftScopeKey={draftScopeKey} />,
            box: task.box,
            hasTask: task.hasTask,
            worktreeId: undefined,
            // Only a paired server takes an update.
            hostId: page?.hostUpdate ? 'runtime:fixture-box' : 'local',
            holdsFiles: true,
            onUploadingChange: noop
          },
          quickOpen: { disabled: false, onOpen: noop },
          command: { value: command, onChange: setCommand },
          modelPill: agent ? { model: 'Opus 5.5', options: 'High' } : undefined,
          showsName: selection?.kind === 'branch',
          showsHost: false,
          source: {
            inTask: namesLinked ? linked : null,
            menu: sourceMenu,
            onMenuChange: setSourceMenu,
            onPick: noop,
            onCleared: noop
          },
          noProject: { selected: false, onSelect: noop, onNewChat: noop },
          contacts: {
            offered: true,
            list: CONTACTS,
            pickedKey: contact?.key ?? null,
            onPick: setContact
          },
          contact: contact && { name: contact.name, agent: 'claude', unavailable: false },
          placement: (options) => (
            <StartPagePlacementChip
              options={options}
              value={place}
              workspaces={workspaces}
              readLastUsed={() => workspaces[1] ?? null}
              isGit
              onChange={setPlace}
              onName={noop}
              onBrowseSources={noop}
              onOpenOptions={() => {
                setPlace(null)
                setAdvancedOpen(true)
              }}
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
        onSmartGitHubItemSelect={({ type, number, title }) =>
          setSelection({ kind: `github-${type}`, label: `#${number} ${title}` })
        }
        onSmartGitLabItemSelect={noop}
        onSmartBranchSelect={(_, label) => setSelection({ kind: 'branch', label })}
        onSmartLinearIssueSelect={noop}
        canReuseSelectedBranch={false}
        reuseSelectedBranch={reuse}
        onReuseSelectedBranchChange={setReuse}
        forkPushWarning={null}
        detectedAgentIds={new Set(['claude', 'codex'])}
        onOpenAgentSettings={noop}
        setupChoiceRevealRequest={0}
        onSetupChoiceRevealed={noop}
        createDisabled={false}
        projectError={null}
        creating={false}
        onCreate={noop}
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
        advancedOpen={advancedOpen}
        onToggleAdvanced={() => setAdvancedOpen((open) => !open)}
        note={note}
        onNoteChange={setNote}
        tags={tags}
        onTagsChange={setTags}
        tagDraft={tagDraft}
        onTagDraftChange={setTagDraft}
        smartNameSelection={selection}
        onClearSmartNameSelection={() => setSelection(null)}
      />
    </div>
  )
}

export const FRAME = {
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
export const TASK = 'Fix the cart badge'

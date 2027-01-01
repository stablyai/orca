import { useState } from 'react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { formatWorkspaceCreateError } from '@/lib/workspace/creation/workspace-create-error-format'
import type { NewWorkspaceComposerCardProps } from '../new-workspace/composer/new-workspace-composer-card-props'
import { CONTACTS, REPO, SHOT } from './start-page-fixture-data'
import type { StartPageHostUpdate } from '@/lib/workspace/creation/start-page-host-update'

import {
  FRAME,
  MAIN,
  MANY_WORKSPACES,
  noop,
  StartPage,
  TASK,
  WORKSPACES
} from './start-page-fixture-form'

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
const IN_TERMINAL = {
  page: { modelPill: undefined },
  agentPickerDraft: {
    agent: 'claude' as const,
    surface: 'terminal' as const,
    choices: { model: 'claude-opus-5-6', options: { effort: 'high' } }
  }
}

const RECENT_PROJECTS = [
  REPO,
  ...['studio', 'docs', 'customer-platform-frontend-worker', 'api'].map((displayName, index) => ({
    ...REPO,
    id: displayName,
    displayName,
    path: `/src/${displayName}`,
    badgeColor: ['#0284c7', '#059669', '#dc7633', '#db2777'][index]
  }))
].map((repo) => ({
  kind: 'project' as const,
  id: repo.id,
  projectId: repo.id,
  displayName: repo.displayName,
  badgeColor: repo.badgeColor,
  repo,
  detail: repo.path
}))

function RecentProjects({ initial = REPO.id }: { initial?: string | null }) {
  const [value, choose] = useState<string | null>(initial)
  return (
    <StartPage
      projectOptions={RECENT_PROJECTS}
      selectedProjectId={value}
      onProjectChange={choose}
      page={{
        projectChips: {
          ranked: RECENT_PROJECTS,
          recentIds: RECENT_PROJECTS.map((item) => item.id)
        },
        ...(value === null ? { startsThread: true, placement: null, source: null } : {}),
        noProject: {
          selected: value === null,
          onSelect: () => choose(null),
          onNewChat: () => choose(null)
        }
      }}
    />
  )
}
export const recentProjects = defineFixture({ ...FRAME, render: () => <RecentProjects /> })
export const recentChat = defineFixture({
  ...FRAME,
  render: () => <RecentProjects initial={null} />
})
export const narrowProjects = defineFixture({
  ...FRAME,
  width: 352,
  render: () => <RecentProjects initial="customer-platform-frontend-worker" />
})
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
        noProject: { selected: true, onSelect: noop, onNewChat: noop }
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
export const asksDefaultPlace = defineFixture({
  ...FRAME,
  store: {
    ...FRAME.store,
    settings: { ...getDefaultSettings(''), experimentalUnifiedSidebar: true }
  },
  render: () => (
    <div className="min-h-[460px]">
      <StartPage />
    </div>
  ),
  interact: () =>
    openWhere(() =>
      document.querySelector<HTMLElement>('[cmdk-item][data-value="last-workspace"]')?.click()
    )
})
export const manyWorkspacesOpen = defineFixture({
  ...FRAME,
  render: () => (
    <div className="min-h-[540px]">
      <StartPage workspaces={MANY_WORKSPACES} />
    </div>
  ),
  interact: () => openWhere()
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
  render: () => <StartPage initialTask={TASK} page={{ threadListOnly: true }} />
})
export const newWorktreeTerminal = defineFixture({
  ...FRAME,
  render: () => <StartPage agent={null} page={{ threadListOnly: true }} />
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
    <div className="min-h-[500px]">
      <RecentProjects />
    </div>
  ),
  interact: async () => {
    document.querySelector<HTMLElement>('[data-project-combobox-root]')?.click()
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
})
async function openAgentPicker(): Promise<void> {
  document
    .querySelector('[data-agent-launch-picker-trigger]')
    ?.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })
    )
  await new Promise((resolve) => setTimeout(resolve, 500))
}
export const pickerOpen = defineFixture({
  ...FRAME,
  render: () => (
    <div className="min-h-[640px]">
      <StartPage initialTask={TASK} />
    </div>
  ),
  interact: openAgentPicker
})
export const pickerOpenNoBots = defineFixture({
  ...FRAME,
  render: () => (
    <div className="min-h-[640px]">
      <StartPage
        initialTask={TASK}
        page={{ contacts: { offered: true, list: [], pickedKey: null, onPick: noop } }}
      />
    </div>
  ),
  interact: openAgentPicker
})
export const onMain = defineFixture({
  ...FRAME,
  render: () => <StartPage on={MAIN} initialTask={TASK} />
})
export const terminal = defineFixture({
  ...FRAME,
  render: () => <StartPage on={MAIN} agent={null} />
})
export const agentInTerminal = defineFixture({
  ...FRAME,
  render: () => <StartPage {...IN_TERMINAL} />
})
export const agentInTerminalTooltip = defineFixture({
  ...FRAME,
  width: 332,
  render: () => <StartPage {...IN_TERMINAL} />,
  interact: async () => {
    const badge = document.querySelector(
      '[data-agent-launch-picker-trigger] [data-composer-compact-icon] [data-slot="tooltip-trigger"]'
    )
    if (!badge?.getClientRects().length) {
      throw new Error('Compact terminal badge is missing or hidden')
    }
    badge.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }))
    await new Promise((resolve) => setTimeout(resolve, 900))
  }
})
export const agentInTerminalNarrow = defineFixture({
  ...FRAME,
  width: 332,
  render: () => <StartPage {...IN_TERMINAL} />
})
export const optionsOpen = defineFixture({
  ...FRAME,
  render: () => (
    <div className="min-h-[460px]">
      <StartPage onParentWorktreeIdChange={noop} />
    </div>
  ),
  interact: async () => {
    await openWhere(() =>
      document.querySelector<HTMLElement>('[aria-label="New workspace options"]')?.click()
    )
    // Nest under and Checkout load on their own.
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
})
export const optionsWithNote = defineFixture({
  ...FRAME,
  width: 332,
  render: () => (
    <div className="min-h-[460px]">
      <StartPage
        advancedOpen
        note="Ship with 2.4.1"
        baseBranch="origin/release/2.4"
        onParentWorktreeIdChange={noop}
      />
    </div>
  ),
  interact: () => new Promise((resolve) => setTimeout(resolve, 600))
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
export const folder = defineFixture({
  ...FRAME,
  render: () => <StartPage selectedRepoIsGit={false} />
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

const oldHost = (
  need: StartPageHostUpdate['need'],
  entry: Partial<NonNullable<StartPageHostUpdate['entry']>>
): Partial<React.ComponentProps<typeof StartPage>> => ({
  initialTask: TASK,
  ...ON_BUILD_BOX,
  page: {
    showsHost: true,
    hostUpdate: {
      hostName: 'build-box',
      need,
      checking: false,
      running: ['downloading', 'restarting'].includes(entry.phase ?? ''),
      onUpdate: noop,
      entry: {
        environmentId: 'fixture-box',
        name: 'build-box',
        phase: 'available',
        currentVersion: '1.4.102',
        targetVersion: '1.4.327',
        progress: null,
        runtimeId: null,
        liveTabCount: 0,
        liveLeafCount: 0,
        support: { installMode: 'interactive', automatic: true, reason: 'available' },
        error: null,
        ...entry
      }
    }
  }
})
export const oldHostUpdate = defineFixture({
  ...FRAME,
  render: () => <StartPage {...oldHost('start', { liveLeafCount: 2 })} createDisabled />
})
export const oldHostNarrow = defineFixture({
  ...FRAME,
  width: 332,
  render: () => <StartPage {...oldHost('start', { liveLeafCount: 2 })} createDisabled />
})
export const oldHostSplit = defineFixture({
  ...FRAME,
  width: 660,
  render: () => <StartPage {...oldHost('start', { liveLeafCount: 2 })} createDisabled />
})
function SendingAfterUpdate(): React.JSX.Element {
  const [running, setRunning] = useState(false)
  const { page, ...card } = oldHost('start', running ? { phase: 'downloading', progress: 42 } : {})
  const hostUpdate = page?.hostUpdate && {
    ...page.hostUpdate,
    running,
    onUpdate: () => setRunning(true)
  }
  return <StartPage {...card} page={{ ...page, hostUpdate }} createDisabled />
}
export const oldHostSending = defineFixture({
  ...FRAME,
  render: () => <SendingAfterUpdate />,
  interact: async () => {
    document.querySelector<HTMLElement>('[data-size="round-label"]')?.click()
    await new Promise((resolve) => setTimeout(resolve, 400))
  }
})
export const oldHostUpdating = defineFixture({
  ...FRAME,
  render: () => (
    <StartPage {...oldHost('start', { phase: 'downloading', progress: 42 })} createDisabled />
  )
})
const openPanel = (label: string) => async (): Promise<void> => {
  ;[...document.querySelectorAll('button')].find((button) => button.textContent === label)?.click()
  await new Promise((resolve) => setTimeout(resolve, 300))
}
export const oldHostFailed = defineFixture({
  ...FRAME,
  render: () => (
    <div className="min-h-[460px]">
      <StartPage
        {...oldHost('start', {
          phase: 'failed',
          error: 'The server did not reconnect on the updated version.'
        })}
        createDisabled
      />
    </div>
  ),
  interact: openPanel('Update by hand')
})
export const oldHostManual = defineFixture({
  ...FRAME,
  render: () => (
    <div className="min-h-[460px]">
      <StartPage
        {...oldHost('start', {
          phase: 'manual',
          targetVersion: null,
          isLinuxOrcad: true,
          support: {
            installMode: 'unsupported-headless-serve',
            automatic: false,
            reason: 'manual-service-update-required'
          }
        })}
        createDisabled
      />
    </div>
  ),
  interact: openPanel('Show steps')
})
export const oldHostChat = defineFixture({
  ...FRAME,
  render: () => <StartPage {...oldHost('chat', {})} />
})
export const oldHostChatConfirm = defineFixture({
  ...FRAME,
  render: () => (
    <div className="min-h-[420px]">
      <StartPage {...oldHost('chat', { liveLeafCount: 3 })} />
    </div>
  ),
  interact: openPanel('Update…')
})

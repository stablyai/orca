import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { AppState } from '../../../../store/types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { RepoScanFailure } from '../../../repo/toolchain/repo-scan-failure'
import { RepoScanUnavailableBadge } from './RepoScanUnavailableBadge'

const repo: Repo = {
  id: 'fixture-repo',
  path: '/home/sample/projects/sample-app',
  displayName: 'sample-app',
  badgeColor: '#6366f1',
  addedAt: 0
}

const unknownFailure: RepoScanFailure = {
  kind: 'unknown',
  reason:
    'worktree list failed for /home/sample/projects/sample-app: fatal: not a git repository (or any of the parent directories): .git',
  executionHostId: 'local',
  isLocalMac: false
}

const archFailure: RepoScanFailure = {
  kind: 'architecture-mismatch',
  reason: 'spawn git EBADARCH: Bad CPU type in executable /opt/sample/bin/git (x86_64) on arm64',
  executionHostId: 'ssh:sample-host',
  isLocalMac: false
}

function SidebarSlice({
  name,
  failure,
  width
}: {
  name: string
  failure: RepoScanFailure
  width: number
}): React.JSX.Element {
  return (
    <div className="bg-worktree-sidebar pt-2 pb-56" style={{ width }}>
      <div
        role="button"
        tabIndex={0}
        // Counts events that reach the header, as the real project header would toggle on them.
        onClick={countHeaderEvent}
        onKeyDown={countHeaderEvent}
        onPointerDown={countHeaderEvent}
        className="flex h-7 items-center gap-1.5 pr-2 pl-2 text-[13px] font-semibold"
      >
        <span className="size-4 shrink-0 rounded-sm bg-muted" />
        <span className="min-w-0 truncate leading-4">{name}</span>
        <RepoScanUnavailableBadge repo={{ ...repo, displayName: name }} failure={failure} />
      </div>
      {['main', 'feature/sample-change'].map((branch) => (
        <div
          key={branch}
          tabIndex={0}
          className="flex h-7 items-center pl-8 text-xs text-muted-foreground"
        >
          {branch}
        </div>
      ))}
    </div>
  )
}

function countHeaderEvent(event: React.SyntheticEvent<HTMLElement>): void {
  const header = event.currentTarget
  header.dataset.headerEvents = String(Number(header.dataset.headerEvents ?? 0) + 1)
}

async function openCard(frame: HTMLElement, expandDetails: boolean): Promise<void> {
  // Keyboard focus opens the card at once, without the hover delay.
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
  frame.querySelector<HTMLButtonElement>('[data-repo-header-action]')?.focus()
  if (!expandDetails) {
    return
  }
  await new Promise((resolve) => requestAnimationFrame(resolve))
  document
    .querySelector<HTMLButtonElement>('[data-repo-scan-failure-card] button[aria-expanded]')
    ?.click()
}

async function clickInCard(selector: string): Promise<void> {
  await new Promise((resolve) => requestAnimationFrame(resolve))
  document.querySelector<HTMLButtonElement>(`[data-repo-scan-failure-card] ${selector}`)?.click()
}

export const closed = defineFixture({
  width: 300,
  render: () => <SidebarSlice name="sample-app" failure={unknownFailure} width={300} />,
  interact: (frame) => openCard(frame, false)
})

export const knownCause = defineFixture({
  width: 300,
  render: () => <SidebarSlice name="sample-app" failure={archFailure} width={300} />,
  interact: (frame) => openCard(frame, false)
})

export const detailsOpen = defineFixture({
  width: 300,
  render: () => <SidebarSlice name="sample-app" failure={unknownFailure} width={300} />,
  interact: (frame) => openCard(frame, true)
})

export const longNameNarrow = defineFixture({
  width: 220,
  render: () => (
    <SidebarSlice name="customer-analytics-platform-monorepo" failure={archFailure} width={220} />
  ),
  interact: (frame) => openCard(frame, true)
})

const slowScan = (): Promise<boolean> =>
  new Promise((resolve) => setTimeout(() => resolve(false), 1000))

// No interact: drive it with real pointer and keys; Retry stays pending for a second.
export const interactive = defineFixture({
  width: 300,
  store: {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: one stub cannot meet the store's overloads; the badge only awaits it.
    fetchWorktrees: slowScan as unknown as AppState['fetchWorktrees']
  },
  render: () => <SidebarSlice name="sample-app" failure={unknownFailure} width={300} />
})

const pendingScan = (): Promise<boolean> => new Promise(() => {})

export const retryPending = defineFixture({
  width: 300,
  store: {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: one stub cannot meet the store's overloads; the badge only awaits it.
    fetchWorktrees: pendingScan as unknown as AppState['fetchWorktrees']
  },
  render: () => <SidebarSlice name="sample-app" failure={unknownFailure} width={300} />,
  interact: async (frame) => {
    await openCard(frame, false)
    await clickInCard('button[aria-busy]')
  }
})

export const copied = defineFixture({
  width: 300,
  setup: () => {
    window.api.ui.writeClipboardText = async () => {}
  },
  render: () => <SidebarSlice name="sample-app" failure={unknownFailure} width={300} />,
  interact: async (frame) => {
    await openCard(frame, true)
    await clickInCard('button[aria-label="Copy details"]')
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
})

export const unavailableRepository = defineFixture({
  width: 320,
  render: () => (
    <SidebarSlice
      name="sample-app"
      failure={{ ...unknownFailure, kind: 'repository-unavailable' }}
      width={320}
    />
  ),
  interact: (frame) => openCard(frame, false)
})

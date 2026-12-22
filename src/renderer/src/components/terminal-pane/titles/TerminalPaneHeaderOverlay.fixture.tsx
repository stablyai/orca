import { Fragment, useRef } from 'react'
import { DndContext } from '@dnd-kit/core'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { SearchAddon } from '@xterm/addon-search'
import { SerializeAddon } from '@xterm/addon-serialize'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import { mintStablePaneId } from '@/lib/pane-manager/pane-layout/mint-stable-pane-id'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'
import TabBar from '../../tab-bar/TabBar'
import { recordRecentTerminalImage } from '../input/recent-terminal-images'
import type { SessionRestoredBannerReason } from '../session-restore/session-restored-banner-pane-state'
import { computePaneTitleOverlayRect } from './pane-title-overlay-rects'
import TerminalPaneHeaderOverlay from './TerminalPaneHeaderOverlay'

const PANES_WIDTH = 688
// The fixture frame pads its content by 16px on each side.
const FRAME_WIDTH = PANES_WIDTH + 32
const DIVIDER_WIDTH = 3
const PANE_HEIGHT = 80
const WORKTREE_ID = 'pane-header-fixture'
const CWD = '/work/acme-web'
const TASK = 'Fix the flaky login test'
const noop = (): void => {}

type PaneSeed = {
  oscTitle: string
  output: string
  /** Reports itself as working. */
  agent?: 'claude' | 'codex'
  userTitle?: string
  restored?: SessionRestoredBannerReason
  image?: string
}

type Scene = {
  tab: TerminalTab
  panes: { managed: ManagedPane; seed: PaneSeed }[]
}

function scene(id: string, seeds: readonly PaneSeed[]): Scene {
  const [first] = seeds
  return {
    tab: {
      id,
      ptyId: null,
      worktreeId: WORKTREE_ID,
      title: first.oscTitle,
      defaultTitle: 'Terminal 1',
      startupCwd: CWD,
      launchAgent: first.agent,
      customTitle: null,
      color: null,
      sortOrder: 0,
      createdAt: 0
    },
    panes: seeds.map((seed, index) => {
      const leafId = mintStablePaneId()
      const terminal = new Terminal()
      if (seed.image) {
        recordRecentTerminalImage(terminal, seed.image)
      }
      return {
        seed,
        managed: {
          id: index + 1,
          leafId,
          stablePaneId: leafId,
          terminal,
          container: document.createElement('div'),
          linkTooltip: document.createElement('div'),
          fitAddon: new FitAddon(),
          searchAddon: new SearchAddon(),
          serializeAddon: new SerializeAddon()
        }
      }
    })
  }
}

function seedStore(scenes: readonly Scene[]): void {
  const statuses: [string, AgentStatusEntry][] = []
  for (const { tab, panes } of scenes) {
    for (const { managed, seed } of panes) {
      if (!seed.agent) {
        continue
      }
      const paneKey = makePaneKey(tab.id, managed.leafId)
      statuses.push([
        paneKey,
        {
          paneKey,
          tabId: tab.id,
          worktreeId: WORKTREE_ID,
          agentType: seed.agent,
          state: 'working',
          prompt: TASK,
          updatedAt: Date.now(),
          stateStartedAt: Date.now(),
          stateHistory: []
        }
      ])
    }
  }
  useAppStore.setState({
    tabsByWorktree: { [WORKTREE_ID]: scenes.map(({ tab }) => tab) },
    runtimePaneTitlesByTabId: Object.fromEntries(
      scenes.map(({ tab, panes }) => [
        tab.id,
        Object.fromEntries(panes.map(({ managed, seed }) => [managed.id, seed.oscTitle]))
      ])
    ),
    agentStatusByPaneKey: acceptedAgentStatuses(statuses)
  })
}

function TabAboveItsPanes({ tab, panes }: Scene): React.JSX.Element {
  const lightTheme = useAppStoreKey('settings', (settings) => settings?.theme === 'light')
  const managerRef = useRef(null)
  const paneTransportsRef = useRef(new Map())
  const renameInputRef = useRef<HTMLInputElement>(null)
  const paneWidth = (PANES_WIDTH - DIVIDER_WIDTH * (panes.length - 1)) / panes.length
  return (
    <div>
      <DndContext>
        <div className="@container/tab-strip h-(--workspace-tab-row-height) border-b border-strip-border bg-tab-bar">
          <TabBar
            tabs={[tab]}
            activeTabId={tab.id}
            activeTabType="terminal"
            worktreeId={WORKTREE_ID}
            groupId={`${tab.id}-group`}
            expandedPaneByTabId={{}}
            showAgentLaunchItems={false}
            onActivate={noop}
            onClose={noop}
            onCloseOthers={noop}
            onCloseToRight={noop}
            onCloseToLeft={noop}
            onNewTerminalTab={noop}
            onNewBrowserTab={noop}
            onSetCustomTitle={noop}
            onSetTabColor={noop}
            onTogglePaneExpand={noop}
          />
        </div>
      </DndContext>
      <div className="relative h-20">
        <div className="terminal-pane-root absolute inset-0 flex" data-pane-headers="">
          {panes.map(({ managed, seed }, index) => (
            <Fragment key={managed.leafId}>
              {index > 0 ? <div className="pane-divider is-vertical relative flex-none" /> : null}
              <div className="pane relative min-w-0 flex-1">
                <div className="xterm-container font-mono text-xs text-foreground">
                  {seed.output}
                </div>
              </div>
            </Fragment>
          ))}
        </div>
        <TerminalPaneHeaderOverlay
          tabId={tab.id}
          worktreeId={WORKTREE_ID}
          cwd={CWD}
          showAlwaysOnHeaders
          isTabPinned={false}
          paneCount={panes.length}
          hasPaneHeader
          activePaneId={1}
          panes={panes.map(({ managed }) => managed)}
          paneTitles={Object.fromEntries(
            panes.flatMap(({ managed, seed }) =>
              seed.userTitle ? [[managed.id, seed.userTitle]] : []
            )
          )}
          sessionRestoredBannerPaneIds={
            new Map(
              panes.flatMap(({ managed, seed }) =>
                seed.restored ? [[managed.id, seed.restored]] : []
              )
            )
          }
          paneTitleOverlayRects={Object.fromEntries(
            panes.map(({ managed }, index) => [
              managed.id,
              computePaneTitleOverlayRect(
                {
                  left: index * (paneWidth + DIVIDER_WIDTH),
                  top: 0,
                  width: paneWidth,
                  height: PANE_HEIGHT
                },
                { left: 0, top: 0 },
                { left: 0, right: 0, top: 0 }
              )
            ])
          )}
          renamingPaneId={null}
          renameValue=""
          renameInputRef={renameInputRef}
          titleUsesLightSurface={lightTheme}
          paneTitleBackground="var(--orca-pane-surface)"
          terminalContentVisible
          hiddenStartupStyle={{}}
          managerRef={managerRef}
          paneTransportsRef={paneTransportsRef}
          onSplitPane={noop}
          onBeginPaneDrag={noop}
          onActivatePaneTitleInteraction={noop}
          onPaneTitleContextMenu={noop}
          onStartRename={noop}
          onRemoveTitle={noop}
          onClosePane={noop}
          onRenameValueChange={noop}
          onRenameSubmit={noop}
          onRenameCancel={noop}
          onRenameBlur={noop}
        />
      </div>
    </div>
  )
}

function paneHeaderFixture(seedsByTab: Readonly<Record<string, readonly PaneSeed[]>>) {
  let scenes: Scene[] = []
  return defineFixture({
    width: FRAME_WIDTH,
    setup: () => {
      scenes = Object.entries(seedsByTab).map(([id, seeds]) => scene(id, seeds))
      seedStore(scenes)
    },
    render: () => (
      <div className="flex flex-col gap-3">
        {scenes.map((tabScene) => (
          <TabAboveItsPanes key={tabScene.tab.id} {...tabScene} />
        ))}
      </div>
    )
  })
}

const claudePane: PaneSeed = {
  oscTitle: `⠂ ${TASK}`,
  output: '> Running pnpm test login',
  agent: 'claude'
}

export const busyLonePane = paneHeaderFixture({ busy: [claudePane] })

export const busySplit = paneHeaderFixture({
  split: [
    claudePane,
    { oscTitle: 'Review the auth middleware', output: '> Reading src/auth.ts', agent: 'codex' }
  ]
})

export const lonePaneKeeps = paneHeaderFixture({
  'user-title': [{ ...claudePane, userTitle: 'Nightly run' }],
  'restore-notice': [{ ...claudePane, restored: 'restored' }],
  'recent-image': [{ ...claudePane, image: `${CWD}/login-error.png` }],
  'idle-shell': [{ oscTitle: 'zsh', output: '$' }],
  'running-shell': [{ oscTitle: 'pnpm dev', output: '$ pnpm dev' }]
})

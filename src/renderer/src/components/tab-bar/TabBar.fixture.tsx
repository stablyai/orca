import { useEffect, useState } from 'react'
import { DndContext } from '@dnd-kit/core'
import { defineFixture } from '../../component-fixtures/component-fixture'
import type { TerminalTab } from '../../../../shared/workspace-layout/terminal-tab-types'
import TabBar from './TabBar'
import type { TabBarProps } from './tab-bar-props'
import {
  buildBrowserPage,
  buildWorkspaceFromPage
} from '../../store/slices/browser/pages/browser-page-records'

const WORKSPACE_ID = 'tab-width-fixture'
const TITLES = [
  'Should we regenerate the conversation title?',
  'Native chat tab title regeneration',
  'Codex Chat',
  "You're the president agent coordinating this review"
]
const noop = (): void => {}
function TabWidthFixture({
  count,
  titles = TITLES,
  agentTabs = true,
  colors,
  browserTabs,
  clientHostedBrowserRows,
  editorFiles,
  tabBarOrder,
  hoveredTabInsertion
}: {
  count: number
  titles?: string[]
  agentTabs?: boolean
  colors?: string[]
} & Pick<
  TabBarProps,
  'browserTabs' | 'clientHostedBrowserRows' | 'editorFiles' | 'tabBarOrder' | 'hoveredTabInsertion'
>): React.JSX.Element {
  const [activeTabId, setActiveTabId] = useState('tab-0')
  const tabs: TerminalTab[] = Array.from({ length: count }, (_, index) => ({
    id: `tab-${index}`,
    worktreeId: WORKSPACE_ID,
    ptyId: null,
    title: titles[index % titles.length],
    customTitle: null,
    color: colors?.[index] ?? null,
    sortOrder: index,
    createdAt: 0,
    launchAgent: agentTabs ? 'codex' : undefined
  }))

  return (
    <DndContext>
      <div className="@container/tab-strip h-(--workspace-tab-row-height) border-b border-strip-border bg-tab-bar">
        <TabBar
          tabs={tabs}
          activeTabId={activeTabId}
          activeTabType="terminal"
          worktreeId={WORKSPACE_ID}
          groupId="tab-width-group"
          browserTabs={browserTabs}
          clientHostedBrowserRows={clientHostedBrowserRows}
          editorFiles={editorFiles}
          tabBarOrder={tabBarOrder}
          hoveredTabInsertion={hoveredTabInsertion}
          expandedPaneByTabId={{}}
          showAgentLaunchItems={false}
          onActivate={setActiveTabId}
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
  )
}

export const availableWidth = defineFixture({
  width: 1280,
  render: () => <TabWidthFixture count={4} />
})

export const twoTabs = defineFixture({
  width: 1280,
  render: () => (
    <TabWidthFixture count={2} titles={['Council Branch Review: Zero Regressions', 'Terminal 1']} />
  )
})

export const single = defineFixture({
  width: 1280,
  render: () => <TabWidthFixture count={1} titles={['Terminal 1']} />
})

export const long = defineFixture({
  width: 1280,
  render: () => <TabWidthFixture count={1} titles={['A very long conversation title '.repeat(8)]} />
})

export const narrow = defineFixture({
  width: 420,
  render: () => <TabWidthFixture count={4} />
})

export const overflowing = defineFixture({
  width: 420,
  render: () => <TabWidthFixture count={12} />
})

export const mixedTypes = defineFixture({
  width: 620,
  render: () => (
    <TabWidthFixture
      count={1}
      titles={['A very long conversation title '.repeat(12)]}
      tabBarOrder={['tab-0', 'browser-0', 'file-0']}
      browserTabs={[
        {
          id: 'browser-0',
          worktreeId: WORKSPACE_ID,
          url: 'https://google.com',
          title: 'Google',
          loading: false,
          faviconUrl: null,
          canGoBack: false,
          canGoForward: false,
          loadError: null,
          createdAt: 0
        }
      ]}
      editorFiles={[
        {
          id: 'file-0',
          worktreeId: WORKSPACE_ID,
          filePath: '/tmp/untitled.md',
          relativePath: 'untitled.md',
          language: 'markdown',
          isDirty: true,
          mode: 'edit'
        }
      ]}
    />
  )
})

export const singleBrowser = defineFixture({
  width: 1000,
  render: () => (
    <TabWidthFixture
      count={0}
      browserTabs={[
        {
          id: 'browser-0',
          worktreeId: WORKSPACE_ID,
          url: 'https://example.com',
          title: 'A browser page with a long descriptive title',
          loading: false,
          faviconUrl: null,
          canGoBack: false,
          canGoForward: false,
          loadError: null,
          createdAt: 0
        }
      ]}
    />
  )
})

const audioPreview = buildBrowserPage(
  'audio-preview',
  WORKSPACE_ID,
  '',
  'HTML preview',
  undefined,
  'preview-page',
  { kind: 'workspace-doc', worktreeId: WORKSPACE_ID, filePath: '/docs/audio.html' }
)
const audioBrowser = buildBrowserPage(
  'audio-browser',
  WORKSPACE_ID,
  'https://example.com',
  'Browser page',
  undefined,
  'browser-page'
)

export const documentAudioProtection = defineFixture({
  width: 760,
  store: {
    browserPagesByWorkspace: { 'audio-preview': [audioPreview], 'audio-browser': [audioBrowser] },
    browserAudiblePageIds: { 'browser-page': true },
    browserAudioMutedTabIds: {}
  },
  render: () => (
    <TabWidthFixture
      count={0}
      browserTabs={[
        buildWorkspaceFromPage('audio-preview', WORKSPACE_ID, audioPreview, [audioPreview.id]),
        buildWorkspaceFromPage('audio-browser', WORKSPACE_ID, audioBrowser, [audioBrowser.id])
      ]}
    />
  )
})

export const singleFile = defineFixture({
  width: 1000,
  render: () => (
    <TabWidthFixture
      count={0}
      editorFiles={[
        {
          id: 'file-0',
          worktreeId: WORKSPACE_ID,
          filePath: '/tmp/notes.md',
          relativePath: 'notes.md',
          language: 'markdown',
          isDirty: true,
          mode: 'edit'
        }
      ]}
    />
  )
})

export const singleHostedPage = defineFixture({
  width: 1000,
  render: () => (
    <TabWidthFixture
      count={0}
      clientHostedBrowserRows={[
        {
          browserPageId: 'hosted-0',
          worktreeId: WORKSPACE_ID,
          url: 'https://example.com',
          title: 'A page hosted on a paired device',
          loading: false,
          browserHostClientId: 'client-0',
          hostDeviceName: 'Phone',
          hostAbsent: false
        }
      ]}
    />
  )
})

function NonAgentTabsFixture(): React.JSX.Element {
  return (
    <TabWidthFixture
      count={2}
      titles={['sh', 'A very long terminal title '.repeat(8)]}
      agentTabs={false}
      tabBarOrder={['tab-0', 'browser-0', 'file-0', 'tab-1', 'browser-1', 'file-1']}
      browserTabs={['Example', 'A very long browser page title '.repeat(8)].map((title, index) => ({
        id: `browser-${index}`,
        worktreeId: WORKSPACE_ID,
        url: 'https://example.com',
        title,
        loading: false,
        faviconUrl: null,
        canGoBack: false,
        canGoForward: false,
        loadError: null,
        createdAt: 0
      }))}
      editorFiles={['notes.md', `${'a-long-file-name-'.repeat(8)}.md`].map((name, index) => ({
        id: `file-${index}`,
        worktreeId: WORKSPACE_ID,
        filePath: `/tmp/${name}`,
        relativePath: name,
        language: 'markdown',
        isDirty: false,
        mode: 'edit'
      }))}
      clientHostedBrowserRows={[
        {
          browserPageId: 'hosted-0',
          worktreeId: WORKSPACE_ID,
          url: 'https://example.com',
          title: 'Hosted page',
          loading: false,
          browserHostClientId: 'client-0',
          hostDeviceName: 'Phone',
          hostAbsent: false
        }
      ]}
    />
  )
}

export const nonAgentTabs = defineFixture({
  width: 1800,
  render: () => <NonAgentTabsFixture />
})

export const nonAgentTabsOverflowing = defineFixture({
  width: 420,
  render: () => <NonAgentTabsFixture />
})

export const constrainedFiles = defineFixture({
  width: 380,
  render: () => (
    <TabWidthFixture
      count={0}
      editorFiles={['first', 'second'].map((name, index) => ({
        id: `file-${index}`,
        worktreeId: WORKSPACE_ID,
        filePath: `/tmp/${name}-${'long-name-'.repeat(12)}.md`,
        relativePath: `${name}-${'long-name-'.repeat(12)}.md`,
        language: 'markdown',
        isDirty: false,
        mode: 'edit'
      }))}
    />
  )
})

function AgentIdentityFixture(): React.JSX.Element {
  const [agentTabs, setAgentTabs] = useState(false)
  return (
    <>
      <button onClick={() => setAgentTabs(!agentTabs)}>Toggle agent identity</button>
      <TabWidthFixture count={2} titles={['sh', 'sh']} agentTabs={agentTabs} />
    </>
  )
}

export const agentIdentityChanges = defineFixture({
  width: 900,
  render: () => <AgentIdentityFixture />
})

export const dragInsertion = defineFixture({
  width: 900,
  render: () => (
    <TabWidthFixture
      count={3}
      titles={['Fix git fetch maintenance lock', 'orca', 'README.md']}
      hoveredTabInsertion={{
        groupId: 'tab-width-group',
        visibleTabId: 'tab-1',
        side: 'right'
      }}
    />
  )
})

/** Collapsed tabs outlive the store reset between fixtures, and the next ones reuse these tab ids. */
function ForgetCollapsedTabsOnUnmount(): null {
  useEffect(
    () => () => {
      localStorage.removeItem('orca.collapsedTabs.v1')
      window.dispatchEvent(new StorageEvent('storage'))
    },
    []
  )
  return null
}

/** Tabs collapsed by double-clicking their icons, the first two pinned; the last stays full width. */
export const collapsed = defineFixture({
  width: 700,
  store: {
    unreadTerminalTabs: { 'tab-1': true },
    browserPagesByWorkspace: {},
    unifiedTabsByWorktree: {
      [WORKSPACE_ID]: (
        [
          ['tab-1', 'terminal'],
          ['file-0', 'editor']
        ] as const
      ).map(([id, contentType], index) => ({
        id,
        entityId: id,
        groupId: 'tab-width-group',
        worktreeId: WORKSPACE_ID,
        contentType,
        label: id,
        customLabel: null,
        color: null,
        sortOrder: index,
        createdAt: 0,
        isPinned: true
      }))
    }
  },
  interact: async (frame) => {
    for (const id of ['tab-0', 'tab-1', 'browser-0', 'file-0']) {
      frame
        .querySelector(`[data-tab-id="${id}"] [data-tab-icon].contents > *`)
        ?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
      await new Promise(requestAnimationFrame)
    }
  },
  render: () => (
    <>
      <ForgetCollapsedTabsOnUnmount />
      <TabWidthFixture
        count={3}
        colors={['#3b82f6', '#22c55e']}
        tabBarOrder={['tab-0', 'tab-1', 'browser-0', 'file-0', 'tab-2']}
        browserTabs={[
          {
            id: 'browser-0',
            worktreeId: WORKSPACE_ID,
            url: 'https://example.com',
            title: 'Example',
            loading: false,
            faviconUrl: null,
            canGoBack: false,
            canGoForward: false,
            loadError: null,
            createdAt: 0
          }
        ]}
        editorFiles={[
          {
            id: 'file-0',
            worktreeId: WORKSPACE_ID,
            filePath: '/tmp/notes.md',
            relativePath: 'notes.md',
            language: 'markdown',
            isDirty: true,
            mode: 'edit'
          }
        ]}
      />
    </>
  )
})

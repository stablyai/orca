import { describe, expect, it } from 'vitest'
import type { AppState } from '@/store/types'
import { buildMobileTerminalSurfaceTabs } from './mobile-session-terminal-tabs'
import { buildMobileBrowserTab } from './mobile-session-browser-tabs'
import { buildMobileFileTab, buildMobileMarkdownTab } from './mobile-session-editor-tabs'
import type { MobileSessionWorktreeInputs } from './types'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: builders read only the seeded fields of these partial store fixtures.
const fixture = <T>(value: Partial<T>): T => value as T

const U = '11111111-1111-4111-8111-111111111111'
const T = '22222222-2222-4222-8222-222222222222'
const LEAF_A = '33333333-3333-4333-8333-333333333333'
const LEAF_B = '44444444-4444-4444-8444-444444444444'

function inputs(fields: Partial<MobileSessionWorktreeInputs> = {}): MobileSessionWorktreeInputs {
  return {
    hostTabIds: new Map([[T, U]]),
    worktreeId: 'wt',
    worktreeInstanceId: undefined,
    terminalTabs: [],
    browserWorkspaces: [],
    browserRuntimeEnvironmentId: null,
    unifiedTabs: [],
    groups: [],
    tabBarOrder: undefined,
    activeGroupId: null,
    tabGroupLayout: undefined,
    openFilesById: undefined,
    fileRevealOwnerByFileId: new Map(),
    openFileIds: [],
    terminalLayoutByTabId: new Map(),
    paneTitlesByTabId: new Map(),
    launchDraftByPaneKey: new Map(),
    editorDraftVersionByFileId: new Map(),
    pagesByBrowserWorkspaceId: new Map(),
    certificateFailureByBrowserPageId: new Map(),
    audibleBrowserPageIds: new Map(),
    audioMutedBrowserWorkspaceIds: new Map(),
    activeEditorFileId: null,
    activeEditorTabType: null,
    activeTerminalTabId: null,
    activeBrowserWorkspaceId: null,
    generatedTitlesEnabled: false,
    terminalTheme: undefined,
    mountedSurfaceCaptureByTabId: new Map(),
    remoteBrowserPageHandlesByPageId: new Map(),
    ...fields
  }
}

const terminal = fixture<AppState['tabsByWorktree'][string][number]>({
  id: T,
  title: 'Terminal',
  ptyId: null
})

describe('window mobile tab references', () => {
  it('projects the mapped unified id for both terminal leaves, never the parent::leaf row id', () => {
    const rows = buildMobileTerminalSurfaceTabs(
      inputs({
        terminalTabs: [terminal],
        terminalLayoutByTabId: new Map([
          [
            T,
            {
              root: {
                type: 'split',
                direction: 'vertical',
                first: { type: 'leaf', leafId: LEAF_A },
                second: { type: 'leaf', leafId: LEAF_B }
              },
              activeLeafId: LEAF_A,
              expandedLeafId: null,
              ptyIdsByLeafId: { [LEAF_A]: 'pty-a', [LEAF_B]: 'pty-b' }
            }
          ]
        ])
      }),
      terminal,
      U
    )
    expect(rows).toHaveLength(2)
    expect(rows.map((row) => row.tabReference)).toEqual([
      { unifiedTabId: U, kind: 'terminal', terminalTabId: T },
      { unifiedTabId: U, kind: 'terminal', terminalTabId: T }
    ])
    expect(
      buildMobileTerminalSurfaceTabs(inputs({ terminalTabs: [terminal] }), terminal)[0]
        ?.tabReference
    ).toBeUndefined()
  })

  it('uses the target runtime page id for a paired browser and omits it before confirmation', () => {
    const workspace = fixture<AppState['browserTabsByWorktree'][string][number]>({
      id: 'browser',
      title: 'Browser',
      activePageId: 'mirror',
      url: 'about:blank',
      loading: false,
      canGoBack: false,
      canGoForward: false
    })
    const page = fixture<AppState['browserPagesByWorkspace'][string][number]>({
      id: 'mirror',
      title: 'Remote',
      url: 'https://example.com',
      browserRuntimeEnvironmentId: 'runtime:server',
      remoteBrowserPageId: 'persisted-remote'
    })
    const base = inputs({
      browserWorkspaces: [workspace],
      browserRuntimeEnvironmentId: 'runtime:server',
      pagesByBrowserWorkspaceId: new Map([['browser', [page]]])
    })
    expect(buildMobileBrowserTab(base, workspace, fixture<Tab>({ id: U }))?.tabReference).toEqual({
      unifiedTabId: U,
      kind: 'browser',
      browserPageId: null
    })
    const confirmed = inputs({
      ...base,
      remoteBrowserPageHandlesByPageId: new Map([
        ['mirror', { environmentId: 'runtime:server', remotePageId: 'remote-page' }]
      ])
    })
    expect(
      buildMobileBrowserTab(confirmed, workspace, fixture<Tab>({ id: U }))?.tabReference
    ).toEqual({
      unifiedTabId: U,
      kind: 'browser',
      browserPageId: 'remote-page'
    })
    for (const provisional of [
      { staged: true },
      { stagedClientHosted: true },
      { restoredFromSession: true }
    ] as const) {
      const unconfirmed = inputs({
        ...base,
        remoteBrowserPageHandlesByPageId: new Map([
          [
            'mirror',
            { environmentId: 'runtime:server', remotePageId: 'remote-page', ...provisional }
          ]
        ])
      })
      expect(
        buildMobileBrowserTab(unconfirmed, workspace, fixture<Tab>({ id: U }))?.tabReference
      ).toEqual({ unifiedTabId: U, kind: 'browser', browserPageId: null })
    }
    expect(buildMobileBrowserTab(base, workspace)?.tabReference).toBeUndefined()
  })

  it('references only real editor slots, not tabless or untitled files', () => {
    const file = fixture<AppState['openFiles'][number]>({
      id: 'file',
      filePath: '/repo/a.ts',
      relativePath: 'a.ts',
      language: 'typescript',
      mode: 'edit',
      isDirty: false
    })
    const base = inputs({
      openFilesById: new Map([['file', file]]),
      fileRevealOwnerByFileId: new Map([['file', 'local']])
    })
    expect(buildMobileFileTab(base, file, fixture<Tab>({ id: U })).tabReference).toEqual({
      unifiedTabId: U,
      kind: 'editor',
      filePath: '/repo/a.ts'
    })
    expect(buildMobileFileTab(base, file).tabReference).toBeUndefined()
    expect(
      buildMobileMarkdownTab(base, { ...file, language: 'markdown' }, fixture<Tab>({ id: U }))
        ?.tabReference
    ).toEqual({
      unifiedTabId: U,
      kind: 'editor',
      filePath: '/repo/a.ts'
    })
    expect(
      buildMobileMarkdownTab(
        base,
        { ...file, language: 'markdown', isUntitled: true },
        fixture<Tab>({ id: U })
      )?.tabReference
    ).toBeUndefined()
  })
})

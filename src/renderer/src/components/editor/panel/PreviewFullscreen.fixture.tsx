import '@/assets/markdown-preview.css'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { makeRepo, makeWorktree } from '../../worktree-jump/worktree-jump-palette-test-fixtures'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { EditorPanelHeader } from './header/EditorPanelHeader'
import { __resetPreviewFullscreenForTests } from './preview-fullscreen'
import { usePreviewFullscreen } from './use-preview-fullscreen'

const ROOT = '/Users/you/projects/orca-plan'
const repo = { ...makeRepo(), path: ROOT, displayName: 'orca-plan' }
const worktree = makeWorktree('wt-plan', 'orca-plan', { path: ROOT, isMainWorktree: true })

const planFile: OpenFile = {
  id: `markdown-preview::${ROOT}/docs/implementation-plan.md`,
  filePath: `${ROOT}/docs/implementation-plan.md`,
  relativePath: 'docs/implementation-plan.md',
  worktreeId: worktree.id,
  language: 'markdown',
  isDirty: false,
  mode: 'markdown-preview'
}

const MATRIX_ROWS = [
  [
    'Markdown Preview',
    'EditorPanelShell',
    'Scroll, search, annotations',
    'EditorPanelHeader',
    'Minimize button or Esc',
    'Widens reading measure to 78em'
  ],
  [
    'Rich Markdown',
    'EditorPanelShell',
    'TipTap undo stack, cursor',
    'EditorPanelHeader',
    'Minimize button or Esc',
    'Keeps review rail aligned'
  ],
  [
    'PDF & Images',
    'EditorPanelShell',
    'PDF page, zoom scale',
    'EditorPanelHeader',
    'Minimize button or Esc',
    'No document reload on toggle'
  ],
  [
    'CSV & Notebooks',
    'EditorPanelShell',
    'Cell selection, filters',
    'EditorPanelHeader',
    'Minimize button or Esc',
    'Full viewport horizontal space'
  ],
  [
    'HTML Doc Preview',
    'HtmlDocPreview',
    'Live webview guest',
    'DocPreviewToolbar',
    'Minimize button or Esc',
    'Preserves webview without reload'
  ]
] as const

const store = {
  settings: getDefaultSettings('/home/fixture'),
  repos: [repo],
  worktreesByRepo: { [repo.id]: [worktree] },
  activeWorktreeId: worktree.id,
  openFiles: [planFile],
  activeFileId: planFile.id
}

function SplitPlanWorkbench(): React.JSX.Element {
  const { isFullscreen, toggleFullscreen } = usePreviewFullscreen({
    surfaceId: `fixture:${planFile.id}`,
    enabled: true,
    isVisible: true
  })
  return (
    <div className="relative flex h-[540px] w-full overflow-hidden border border-border bg-shell-frame">
      <aside className="flex w-44 shrink-0 flex-col border-r border-border bg-sidebar p-3 text-xs text-muted-foreground">
        <div className="font-semibold text-foreground">Workspaces</div>
        <div className="mt-2 rounded bg-sidebar-accent px-2 py-1 text-foreground">orca-plan</div>
      </aside>
      <div className="relative flex min-w-0 flex-1">
        <section className="relative z-10 flex w-1/2 min-w-0 flex-col border-r border-border bg-background p-4 text-xs text-muted-foreground">
          <div className="font-medium text-foreground">Agent Chat / Terminal</div>
          <p className="mt-2">
            Left pane simulating a live RetainedPaneHost (z-10) that fullscreen preview must cover
            cleanly.
          </p>
        </section>
        <div
          data-tab-group-body-id="right-preview-group"
          className="relative isolate flex w-1/2 min-w-0 flex-1 overflow-hidden bg-editor-surface"
        >
          <div
            data-preview-fullscreen={isFullscreen ? 'true' : undefined}
            className="flex min-h-0 min-w-0 flex-1 flex-col bg-editor-surface"
          >
            <EditorPanelHeader
              activeFile={planFile}
              copiedPathVisible={false}
              canToggleFullscreen
              isFullscreen={isFullscreen}
              onToggleFullscreen={toggleFullscreen}
              isSingleDiff={false}
              isDiffSurface={false}
              isMarkdown
              isCsv={false}
              isNotebook={false}
              hasEditorToggle={false}
              availableEditorToggleModes={[]}
              effectiveToggleValue="rich"
              canOpenPreview={false}
              canShowMarkdownPreview={false}
              canShowMarkdownTableOfContents
              isMarkdownTableOfContentsDisabled={false}
              shouldShowMarkdownExportAction
              canExportMarkdownToPdf
              showMarkdownTableOfContents={false}
              canShowMarkdownFrontmatterToggle={false}
              markdownFrontmatterVisible={false}
              sideBySide={false}
              openFileState={{ canOpen: false }}
              onCopyPath={() => {}}
              onOpenDiffTargetFile={() => {}}
              onOpenPreview={() => {}}
              onOpenMarkdownPreview={() => {}}
              onToggleSideBySide={() => {}}
              onEditorToggleChange={() => {}}
              onToggleMarkdownTableOfContents={() => {}}
              onToggleMarkdownFrontmatter={() => {}}
              onExportMarkdownToPdf={() => {}}
            />
            <div className="markdown-preview-shell min-h-0 flex-1">
              <div
                className="markdown-preview h-full min-h-0 overflow-auto scrollbar-editor"
                style={{ fontSize: '14px' }}
              >
                <div className="markdown-body">
                  <h1>Implementation Plan: Preview Fullscreen Mode</h1>
                  <p>
                    When reviewing AI-generated plans alongside a chat or terminal pane, narrow
                    split panes compress wide comparison matrices and architecture tables.
                  </p>
                  <h2>Surface Support Matrix</h2>
                  <table>
                    <thead>
                      <tr>
                        <th>Surface</th>
                        <th>Host Component</th>
                        <th>State Preserved</th>
                        <th>Header Chrome</th>
                        <th>Exit Path</th>
                        <th>Notes</th>
                      </tr>
                    </thead>
                    <tbody>
                      {MATRIX_ROWS.map((row) => (
                        <tr key={row[0]}>
                          {row.map((cell) => (
                            <td key={cell}>{cell}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

/** Narrow right-side split preview before activating fullscreen. */
export const splitView = defineFixture({
  width: 1200,
  store,
  setup: __resetPreviewFullscreenForTests,
  render: () => <SplitPlanWorkbench />
})

/** In-window fullscreen activated via the header button, expanding over sidebar and left pane. */
export const fullscreenActive = defineFixture({
  width: 1200,
  store,
  setup: __resetPreviewFullscreenForTests,
  render: () => <SplitPlanWorkbench />,
  interact: async (frame) => {
    const toggle = frame.querySelector<HTMLButtonElement>('[data-editor-fullscreen-toggle]')
    toggle?.click()
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
})

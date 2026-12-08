import EditorPanel from '@/components/editor/EditorPanel'
import { openKnowledgeFile } from '@/components/plugins/view/plugin-view-host-actions'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { parsePluginDeclarativeTree } from '../../../../../shared/plugins/declarative/plugin-declarative-tree'
import { PluginDeclarativeView } from './PluginDeclarativeView'
import trees from './knowledge-panel-fixture.json'

function panel(scenario: keyof typeof trees) {
  const parsed = parsePluginDeclarativeTree(trees[scenario])
  if (!parsed.ok) {
    throw new Error('Seeded Knowledge panel tree failed validation')
  }
  return <PluginDeclarativeView tree={parsed.tree} onEvent={() => {}} />
}

export const browse = defineFixture({ width: 720, render: () => panel('configured folder') })
export const browseMobile = defineFixture({ width: 360, render: () => panel('configured folder') })
export const configure = defineFixture({ width: 720, render: () => panel('configure folder') })
export const empty = defineFixture({ width: 360, render: () => panel('folder not configured') })

const workspaceId = folderWorkspaceKey('seeded-garden-home')
const filePath = '/seeded/knowledge/private/projects/community-garden.md'
const content =
  '# Community garden\n\n## State\n\nPlanting starts in spring.\n\nFor the Seedling demo, use short answers.\n'

export const mainPane = defineFixture({
  width: 1120,
  store: {
    settings: { ...getDefaultSettings('/seeded'), markdownDefaultViewMode: 'rich' },
    activeWorktreeId: workspaceId,
    folderWorkspaces: [
      makeFolderWorkspace({ id: 'seeded-garden-home', folderPath: '/seeded/bots/garden' })
    ]
  },
  setup() {
    window.api.fs.readFile = async () => ({ content, isBinary: false })
    window.api.fs.listMarkdownDocuments = async () => []
  },
  async interact(frame) {
    const row = [...frame.querySelectorAll<HTMLElement>('[role="treeitem"]')].find((item) =>
      item.textContent?.includes('community-garden.md')
    )
    if (!row) {
      throw new Error('Seeded Knowledge file was not rendered')
    }
    row.click()
    const opened = useAppStore.getState().openFiles.find((file) => file.filePath === filePath)
    if (
      !opened?.readOnly ||
      opened.mode !== 'markdown-preview' ||
      opened.worktreeId !== workspaceId ||
      opened.runtimeEnvironmentId !== null
    ) {
      throw new Error(
        'Knowledge file did not open read-only in its bot workspace on the storage host'
      )
    }
    for (let attempt = 0; attempt < 100; attempt++) {
      if (frame.textContent?.includes('Planting starts in spring.')) {
        return
      }
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    throw new Error(
      `The main editor did not display the seeded Knowledge file: ${JSON.stringify({ active: useAppStore.getState().activeFileId, opened: opened.id, text: frame.textContent?.slice(0, 1800) })}`
    )
  },
  render() {
    const parsed = parsePluginDeclarativeTree(trees['configured folder'])
    if (!parsed.ok) {
      throw new Error('Seeded Knowledge tree failed validation')
    }
    return (
      <div className="flex h-[600px] overflow-hidden border border-border">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-editor-surface">
          <EditorPanel />
        </div>
        <div className="w-80 shrink-0 border-l border-border">
          <PluginDeclarativeView
            tree={parsed.tree}
            onEvent={(_callback, args) => {
              const selected = args[0]
              if (
                selected &&
                typeof selected === 'object' &&
                !Array.isArray(selected) &&
                selected.key === 'garden-project'
              ) {
                const result = openKnowledgeFile({
                  kind: 'open-knowledge-file',
                  requestId: 'seeded-open-record',
                  worktreeId: workspaceId,
                  filePath,
                  preview: true
                })
                if (!result.ok) {
                  throw new Error(result.message)
                }
              }
            }}
          />
        </div>
      </div>
    )
  }
})

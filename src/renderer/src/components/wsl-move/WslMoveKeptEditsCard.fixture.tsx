import { defineFixture } from '../../component-fixtures/component-fixture'
import type { WslMoveKeptEdit } from '../../../../shared/wsl-move/wsl-move-kept-edit'
import { WslMoveKeptEditsCard } from './WslMoveKeptEditsCard'

const SIDEBAR_WIDTH = 280

const edits = (count: number, projects: readonly string[]): WslMoveKeptEdit[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `${index}`,
    projectName: projects[index % projects.length],
    environmentId: 'wsl:Ubuntu',
    file: {
      filePath: `/home/dev/app/${index}.ts`,
      relativePath: `${index}.ts`,
      worktreeId: 'app::/home/dev/app',
      language: 'typescript',
      dirtyDraftContent: `${index}`
    }
  }))

const card = (kept: WslMoveKeptEdit[]) =>
  defineFixture({
    width: SIDEBAR_WIDTH,
    render: () => (
      <WslMoveKeptEditsCard
        edits={kept}
        perOpen={10}
        opening={false}
        onOpen={() => undefined}
        onLater={() => undefined}
        onHide={() => undefined}
      />
    )
  })

export const oneEdit = card(edits(1, ['billing']))
export const manyEdits = card(
  edits(23, ['billing', 'acme_platform_reconciliation_worker_service', 'docs'])
)

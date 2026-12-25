import { defineFixture } from '../../component-fixtures/component-fixture'
import type { WslMoveKeptEdit } from '../../../../shared/wsl-move/wsl-move-kept-edit'
import { WslMoveKeptEditsCard } from './WslMoveKeptEditsCard'

const SIDEBAR_WIDTH = 280
const WIDE_SIDEBAR_WIDTH = 420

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

const card = (kept: WslMoveKeptEdit[], width = SIDEBAR_WIDTH) =>
  defineFixture({
    width,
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
const manyKept = edits(23, ['billing', 'acme_platform_reconciliation_worker_service', 'docs'])
export const manyEdits = card(manyKept)
export const manyEditsWideSidebar = card(manyKept, WIDE_SIDEBAR_WIDTH)

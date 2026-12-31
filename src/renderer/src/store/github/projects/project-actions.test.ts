import { afterEach, expect, it, vi } from 'vitest'
import { buildBoardColumns } from '#shared/github/projects/project-board-columns'
import { projectRelationsTableFixture } from '#shared/github/projects/project-relations.test-fixture'
import type { GetProjectViewTableArgs } from '#shared/github/projects/project-request-types'
import type {
  GetProjectViewTableResult,
  GitHubProjectMutationResult
} from '#shared/github/projects/project-result-types'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { projectViewCacheKey } from '@/store/github/cache/cache-identity'

afterEach(() => vi.unstubAllGlobals())

const status = {
  kind: 'single-select',
  id: 'status',
  name: 'Status',
  dataType: 'SINGLE_SELECT',
  options: [
    { id: 'todo', name: 'Todo', color: 'GRAY' },
    { id: 'done', name: 'Done', color: 'GREEN' }
  ]
} satisfies Parameters<typeof buildBoardColumns>[0]

function board(projectNumber: number, option: (typeof status.options)[number]) {
  const table = projectRelationsTableFixture()
  table.project = { ...table.project, id: `project-${projectNumber}`, number: projectNumber }
  table.selectedView = {
    ...table.selectedView,
    layout: 'BOARD_LAYOUT',
    verticalGroupByFields: [status]
  }
  const row = table.rows[0]
  table.rows = [
    {
      ...row,
      content: { ...row.content, title: 'Ship release notes' },
      fieldValuesByFieldId: {
        status: {
          kind: 'single-select',
          fieldId: 'status',
          optionId: option.id,
          name: option.name,
          color: option.color
        }
      }
    }
  ]
  table.totalCount = 1
  return table
}

it('keeps a saved card in its new lane when project reads overlap the move', async () => {
  const snapshotTaken = Promise.withResolvers<void>()
  const deliverSnapshot = Promise.withResolvers<void>()
  const saveStarted = Promise.withResolvers<void>()
  const finishSave = Promise.withResolvers<void>()
  let delayOldSnapshot = false
  let savedOption = status.options[0]
  vi.stubGlobal('window', {
    api: {
      gh: {
        getProjectViewTable: async (
          args: GetProjectViewTableArgs
        ): Promise<GetProjectViewTableResult> => {
          const data = board(args.projectNumber, savedOption)
          if (delayOldSnapshot && args.projectNumber === 1 && savedOption.id === 'todo') {
            snapshotTaken.resolve()
            await deliverSnapshot.promise
          }
          return { ok: true, data }
        },
        updateProjectItemField: async (): Promise<GitHubProjectMutationResult> => {
          saveStarted.resolve()
          await finishSave.promise
          savedOption = status.options[1]
          return { ok: true }
        }
      }
    }
  })
  const store = createTestStore()
  const refresh = (projectNumber: number, queryOverride?: string) =>
    store.getState().fetchProjectViewTable(
      { kind: 'local' },
      {
        owner: 'acme',
        ownerType: 'organization',
        projectNumber,
        viewId: 'view-1',
        queryOverride
      },
      { force: true }
    )
  const key = (queryOverride?: string) =>
    projectViewCacheKey('organization', 'acme', 1, 'view-1', queryOverride)

  await refresh(1)
  delayOldSnapshot = true
  const olderRead = refresh(1)
  await snapshotTaken.promise
  const move = store.getState().updateProjectFieldValue(key(), 'populated', 'status', {
    kind: 'single-select',
    optionId: 'done'
  })
  await saveStarted.promise
  const overlappingRead = refresh(1, 'is:issue')
  expect(await refresh(2)).toMatchObject({ ok: true, data: { project: { number: 2 } } })

  finishSave.resolve()
  expect(await move).toEqual({ ok: true })
  deliverSnapshot.resolve()
  await Promise.all([olderRead, overlappingRead])

  for (const cacheKey of [key(), key('is:issue')]) {
    const rows = store.getState().projectViewCache[cacheKey]?.data?.rows ?? []
    const lane = buildBoardColumns(status, rows).find((column) =>
      column.rows.some((row) => row.id === 'populated')
    )
    expect(lane?.label).toBe('Done')
  }
})

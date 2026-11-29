import { expect, it, vi } from 'vitest'
import { join } from 'node:path'
import { dispatch, type HandlerContext } from '../dispatch/dispatch'

function fixture(group: string) {
  const call = vi.fn(async (method: string, params?: { projectGroupId: string }) => {
    if (method === 'projectGroup.list') {
      return {
        result: {
          groups: [
            { id: 'local-projects', name: 'Projects' },
            { id: 'remote-projects', name: 'Projects' }
          ]
        }
      }
    }
    if (method === 'folderWorkspace.create') {
      return {
        result: {
          folderWorkspace: { id: 'folder-created', projectGroupId: params?.projectGroupId }
        }
      }
    }
    throw new Error(`Unexpected method ${method}`)
  })
  const context = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this command only uses the runtime client's call method.
    client: { call } as unknown as HandlerContext['client'],
    flags: new Map<string, string | boolean>([
      ['group', group],
      ['name', 'Delivery']
    ]),
    json: true,
    cwd: join(process.cwd(), 'caller')
  }
  return { call, context }
}

it('creates a Folder in the selected Group and prints its reusable selector', async () => {
  const { context, call } = fixture('remote-projects')
  context.flags.set('path', './delivery')
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    await dispatch(['worktree', 'create-folder'], context)
    expect(call).toHaveBeenCalledWith('folderWorkspace.create', {
      projectGroupId: 'remote-projects',
      name: 'Delivery',
      folderPath: join(context.cwd, 'delivery')
    })
    expect(JSON.parse(log.mock.calls[0]![0])).toMatchObject({
      result: {
        selector: 'folder:folder-created',
        folderWorkspace: { projectGroupId: 'remote-projects' }
      }
    })
  } finally {
    log.mockRestore()
  }
})

it('refuses an ambiguous Group name before calling create', async () => {
  const { context, call } = fixture('Projects')
  await expect(dispatch(['worktree', 'create-folder'], context)).rejects.toThrow(/ambiguous/)
  expect(call).toHaveBeenCalledTimes(1)
})

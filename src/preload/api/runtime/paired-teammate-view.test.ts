import { expect, it, vi } from 'vitest'
import { teammateViewOwner } from '#shared/workspace/identity/teammate-view-owner-name'
import { personWorkspaceKey } from '#shared/workspace/identity/person-workspace-key'
import { pairedTeammateView } from './paired-teammate-view'

it('keeps calls waiting when the same view is opened again before its bind settles', async () => {
  const view = personWorkspaceKey({ folderWorkspaceId: 'f', botId: 'b', accountId: 'a' })
  let settle = (): void => {}
  const bind = vi.fn(() => new Promise<void>((resolve) => (settle = resolve)))
  const views = pairedTeammateView(bind)

  const first = views.open({ view, environmentId: 'server' })
  const call = views.pending(teammateViewOwner(view))!(async () => 'answer')
  const second = views.open({ view, environmentId: 'server' })
  settle()

  await expect(Promise.all([first, second, call])).resolves.toEqual([
    undefined,
    undefined,
    'answer'
  ])
  expect(bind).toHaveBeenCalledTimes(1)
})

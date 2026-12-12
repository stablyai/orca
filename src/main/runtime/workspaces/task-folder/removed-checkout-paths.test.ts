import { expect, it } from 'vitest'
import type { TaskFolderMemberCheckout } from '../../../../shared/project/task-folder/task-folder-types'
import { removedCheckoutPaths } from './removed-checkout-paths'

function member(
  kind: TaskFolderMemberCheckout['kind'],
  checkoutPath: string
): TaskFolderMemberCheckout {
  return {
    memberId: checkoutPath,
    displayName: checkoutPath,
    kind,
    sourcePath: `/source${checkoutPath}`,
    checkoutPath,
    relativePath: checkoutPath
  }
}

it('lists the anchor once and its Git companions, but not linked folders whose targets stay', () => {
  const members = [
    member('git', '/task/api'),
    member('folder', '/task/docs'),
    member('git', '/task/web')
  ]

  expect(removedCheckoutPaths('/task/web', members)).toEqual(['/task/web', '/task/api'])
})

it('lists only the Git companions of a folder workspace, which deletes no checkout of its own', () => {
  const members = [member('git', '/task/api'), member('folder', '/task/docs')]

  expect(removedCheckoutPaths('', members)).toEqual(['/task/api'])
  expect(removedCheckoutPaths('', undefined)).toEqual([])
})

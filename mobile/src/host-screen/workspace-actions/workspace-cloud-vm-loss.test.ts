// Data loss: deleting a cloud VM's last workspace destroys its disk, so an answer from an earlier look must not
// hide the warning once the VM can no longer be asked.
import { QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import {
  createFakeRpcClient,
  rpcSuccess
} from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { createOrcaQueryClient } from '../../query/orca-query-client'
import { mountFixture } from '../../test-support/mount-fixture'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import * as cloudVm from './workspace-cloud-vm-loss'
import { WorkspaceDeleteConfirmSheet } from './workspace-delete-confirm-sheet'

const sheet = vi.hoisted((): { press?: () => void; ready?: boolean } => ({}))
vi.mock('react-native', () => ({ Platform: { OS: 'ios' }, Text: 'Text' }))
vi.mock('../../theme/themed-styles', () => ({
  themedStyleSheet: () => ({}),
  useThemedStyles: () => ({})
}))
vi.mock('../../components/sheets/ConfirmModal', () => ({
  ConfirmContent: (props: { onConfirm: () => void; confirmInSheet: { ready: boolean } }) => {
    sheet.press = props.onConfirm
    sheet.ready = props.confirmInSheet.ready
    return null
  }
}))
vi.mock('@react-native-async-storage/async-storage', () => ({ default: {} }))

afterEach(() => vi.useRealTimers())

const pass = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })

it('warns when the VM cannot be asked again, though another workspace was left the last time', async () => {
  vi.useFakeTimers()
  const fake = createFakeRpcClient()
  const queries = createOrcaQueryClient()
  const row = mountFixture<Worktree>({
    worktreeId: 'shop::/w/last',
    recipeEnvironment: { name: 'Dev', destroys: true }
  })
  const seen: unknown[] = []
  const Question = () => {
    seen.push(
      cloudVm.useCloudVmLoss({ hostId: 'h', rowClient: fake, routeHost: 'runtime:vm-1', row })
    )
    return null
  }
  const open = async () => {
    const sheet = create(
      createElement(QueryClientProvider, { client: queries }, createElement(Question))
    )
    await pass(0)
    return sheet
  }

  const first = await open()
  expect(seen.at(-1)).toBe('checking')
  const [asked] = fake.requests.splice(0)
  asked?.resolve(
    rpcSuccess('worktree.list', { worktrees: [{ id: 'shop::/w/last' }, { id: 'shop::/w/other' }] })
  )
  await pass(0)
  expect(seen.at(-1)).toBe('kept')
  act(() => first.unmount())

  const second = await open()
  fake.requests.splice(0)[0]?.reject(new Error('VM is asleep'))
  await pass(0)
  expect(seen.at(-1)).toBe('lost')
  act(() => second.unmount())

  const third = await open()
  expect(seen.at(-1)).toBe('checking')
  // One more for the answer to reach the sheet.
  await pass(2_001)
  expect(seen.at(-1)).toBe('lost')
  act(() => third.unmount())
  queries.clear()
})

it('warns in place of deleting when the other workspace went while the sheet was open', async () => {
  vi.useFakeTimers()
  const fake = createFakeRpcClient()
  const queries = createOrcaQueryClient()
  const row = mountFixture<Worktree>({
    worktreeId: 'shop::/w/sheet',
    repo: 'shop',
    branch: 'sheet',
    recipeEnvironment: { name: 'Dev', destroys: true }
  })
  let deleted = 0
  const open = create(
    createElement(
      QueryClientProvider,
      { client: queries },
      createElement(WorkspaceDeleteConfirmSheet, {
        row,
        hostId: 'h',
        rowClient: fake,
        routeHost: 'runtime:vm-1',
        onCancel: () => {},
        onDelete: () => {
          deleted += 1
        }
      })
    )
  )
  await pass(0)
  const answer = async (...ids: string[]) => {
    for (const { method, resolve, reject } of fake.requests.splice(0)) {
      if (method === 'worktree.list') {
        resolve(rpcSuccess(method, { worktrees: ids.map((id) => ({ id })) }))
      } else {
        reject(new Error('not checked'))
      }
    }
    await pass(1)
  }
  await answer('shop::/w/sheet', 'shop::/w/other')
  await pass(2_001)
  expect(sheet.ready).toBe(true)

  act(() => sheet.press?.())
  await pass(0)
  await answer('shop::/w/sheet')
  expect(deleted).toBe(0)
  act(() => sheet.press?.())
  await pass(0)
  expect(deleted).toBe(1)
  act(() => open.unmount())
  queries.clear()
})

// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import {
  drawTabsFromMain,
  type TabsDrawnFromMain
} from '@/store/slices/tabs/tabs-drawn-from-main.test-fixture'
import { migrateWorktreeIdentityWithOpenEditors } from './move-open-editors-with-workspace'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeRpcClientWithLayoutApply(await importOriginal())
)
vi.mock('@/runtime/workspace-layout/frames/runtime-layout-client', async (importOriginal) =>
  (
    await import('@/runtime/workspace-layout/testing/layout-apply-test-transport.test-fixture')
  ).runtimeLayoutClientWithTestFrames(await importOriginal())
)

let main: TabsDrawnFromMain

describe('migrateWorktreeIdentityWithOpenEditors', () => {
  beforeEach(async () => {
    useAppStore.setState(useAppStore.getInitialState(), true)
    main = await drawTabsFromMain(useAppStore)
  })

  afterEach(() => main.close())

  const open = (filePath: string, worktreeId: string, diff = false): void => {
    useAppStore.getState().openFile(
      {
        filePath,
        relativePath: filePath.split(/[\\/]/).pop()!,
        worktreeId,
        runtimeEnvironmentId: null,
        language: 'plaintext',
        ...(diff
          ? { mode: 'diff' as const, diffSource: 'staged' as const }
          : { mode: 'edit' as const })
      },
      { suppressActiveRuntimeFallback: true }
    )
  }

  const migrateAndListPaths = async (oldWorktreeId: string, newWorktreeId: string) => {
    await main.settle()
    migrateWorktreeIdentityWithOpenEditors({ oldWorktreeId, newWorktreeId }, undefined)
    await main.settle()
    return useAppStore
      .getState()
      .openFiles.map((f) => f.filePath)
      .sort()
  }

  it('keeps a file at its old path when its destination is open and moves the others', async () => {
    open('/old/a.txt', 'repo::/old')
    open('/old/b.txt', 'repo::/old')
    open('/new/a.txt', 'repo::/new')
    expect(await migrateAndListPaths('repo::/old', 'repo::/new')).toEqual([
      '/new/a.txt',
      '/new/b.txt',
      '/old/a.txt'
    ])
  })

  it('matches a Windows destination written with the destination separators', async () => {
    open('C:\\old\\a.txt', 'repo::C:\\old')
    open('C:\\old\\b.txt', 'repo::C:\\old')
    open('C:\\new\\a.txt', 'repo::C:\\new')
    expect(await migrateAndListPaths('repo::C:\\old', 'repo::C:\\new')).toEqual([
      'C:\\new\\a.txt',
      'C:\\new\\b.txt',
      'C:\\old\\a.txt'
    ])
  })

  it('moves a diff whose new path is open only as an edit tab', async () => {
    open('/old/a.txt', 'repo::/old', true)
    open('/new/a.txt', 'repo::/new')
    await migrateAndListPaths('repo::/old', 'repo::/new')
    expect(
      useAppStore
        .getState()
        .openFiles.map(({ filePath, mode }) => `${mode} ${filePath}`)
        .sort()
    ).toEqual(['diff /new/a.txt', 'edit /new/a.txt'])
  })

  it('keeps a file whose new path a kept file still holds, through a chain', async () => {
    open('/parent/old/old/a.txt', 'repo::/parent/old')
    open('/parent/old/a.txt', 'repo::/parent/old')
    open('/parent/old/b.txt', 'repo::/parent/old')
    open('/parent/a.txt', 'repo::/parent')
    expect(await migrateAndListPaths('repo::/parent/old', 'repo::/parent')).toEqual([
      '/parent/a.txt',
      '/parent/b.txt',
      '/parent/old/a.txt',
      '/parent/old/old/a.txt'
    ])
  })
})

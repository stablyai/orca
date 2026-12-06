import { expect, it } from 'vitest'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { WorktreeCatalogReadError } from '../../worktree/catalog/worktree-catalog-read-error'
import { armHostCatalogRecovery, hostWorktreeCatalogLoad } from './host-worktree-catalog-load'

it('holds a terminal catalog cost across automatic reads until explicit recovery or connection change', () => {
  const client = createFakeRpcClient()
  const load = hostWorktreeCatalogLoad(client, 'seeded')
  const error = new WorktreeCatalogReadError('page_catalog_too_large')
  load.start('epoch-1', undefined).finish(false, error)
  expect(() => load.start('epoch-1', undefined)).toThrow(error)
  expect(() => load.start('epoch-1', undefined)).toThrow(error)
  const canceled = new AbortController()
  const recovery = armHostCatalogRecovery(client, 'seeded', 'epoch-1', 'retry', true, () => true)
  expect(() => load.start('epoch-1', undefined)).toThrow(error)
  const retry = load.start('epoch-1', canceled.signal, recovery.meta)
  expect(retry.fresh).toBe(true)
  expect(() => load.start('epoch-1', undefined)).toThrow(error)
  canceled.abort()
  retry.finish(false, canceled.signal.reason)
  expect(() => load.start('epoch-1', undefined)).toThrow(error)
  expect(() => load.start('epoch-1', undefined, recovery.meta)).toThrow('not_connected')
  recovery.clear()
  const owner = armHostCatalogRecovery(client, 'seeded', 'epoch-1', 'pull', false, () => true)
  const pull = load.start('epoch-1', undefined, owner.meta)
  owner.clear()
  pull.finish(false, error)
  expect(load.snapshot().failure?.intent).toBe('pull')
  expect(() => load.start('epoch-1', undefined)).toThrow(error)
  const reconnect = load.start('epoch-2', undefined)
  reconnect.finish(true, undefined)
  expect(load.snapshot().failure).toBeUndefined()
})

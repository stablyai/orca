import { expect, it } from 'vitest'
import { createFakeRpcClient } from '../../mobile-web-shell/test-support/bridge-host-test-fakes'
import { WorktreeCatalogReadError } from '../../worktree/catalog/worktree-catalog-read-error'
import { hostWorktreeCatalogLoad } from './host-worktree-catalog-load'

it('holds a terminal catalog cost across automatic reads until explicit recovery or connection change', () => {
  const load = hostWorktreeCatalogLoad(createFakeRpcClient(), 'seeded')
  const error = new WorktreeCatalogReadError('page_catalog_too_large')
  load.start('epoch-1', undefined).finish(false, error)
  expect(() => load.start('epoch-1', undefined)).toThrow(error)
  expect(() => load.start('epoch-1', undefined)).toThrow(error)
  const canceled = new AbortController()
  load.requestIntent('retry')
  const retry = load.start('epoch-1', canceled.signal)
  expect(() => load.start('epoch-1', undefined)).toThrow(error)
  canceled.abort()
  retry.finish(false, canceled.signal.reason)
  expect(() => load.start('epoch-1', undefined)).toThrow(error)
  const clear = load.requestIntent('pull')
  const pull = load.start('epoch-1', undefined)
  clear()
  pull.finish(false, error)
  expect(load.snapshot().failure?.intent).toBe('pull')
  expect(() => load.start('epoch-1', undefined)).toThrow(error)
  const reconnect = load.start('epoch-2', undefined)
  reconnect.finish(true, undefined)
  expect(load.snapshot().failure).toBeUndefined()
})

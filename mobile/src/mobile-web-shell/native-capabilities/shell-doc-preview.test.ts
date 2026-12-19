import { expect, it, vi } from 'vitest'
import { createStableLogicalRpcClient } from '../../transport/connection/stable-logical-rpc-client'
import { createFakeRpcClient, rpcSuccess } from '../test-support/bridge-host-test-fakes'
import { createShellDocPreview } from './shell-doc-preview'

vi.mock('expo-crypto', async () => ({ randomUUID: (await import('node:crypto')).randomUUID }))
vi.mock('expo-modules-core', () => ({ requireOptionalNativeModule: () => null }))

function createView() {
  return {
    openDocPreview: async (grantId: string, entry: string) =>
      `orca-mobile-preview://${grantId}/${entry}`,
    closeDocPreview: vi.fn(async (_grantId: string) => {}),
    replyDocPreview: vi.fn(async () => {})
  }
}

const source = { action: 'open', worktreeId: 'one', entryRelativePath: 'reports/index.html' }
const document = rpcSuccess('read', { content: '<h1>Report</h1>', isBinary: false })

it('falls back before reading entries the native URL policy cannot serve', async () => {
  const client = createFakeRpcClient()
  const preview = createShellDocPreview(createView())
  for (const entryRelativePath of ['draft\\notes.html', '表'.repeat(1000) + '.html']) {
    expect(await preview.serve({ ...source, entryRelativePath }, client)).toEqual({ preview: null })
  }
  expect(client.requests).toHaveLength(0)
})

it('revokes the old grant and drops a delayed resource response after same-path cutover', async () => {
  const first = createFakeRpcClient()
  const replacement = createFakeRpcClient()
  const logical = createStableLogicalRpcClient(first, 'lan')
  const view = createView()
  const preview = createShellDocPreview(view)
  const opening = preview.serve(source, logical)
  first.requests[0].resolve(document)
  const { preview: opened } = await opening
  expect(opened).not.toBeNull()
  const grantId = opened!.grantId
  const pending = preview.read(
    {
      requestId: 'asset',
      grantId,
      relativePath: 'reports/plot.svg',
      method: 'GET'
    },
    logical
  )

  await logical.migrateTo(replacement, 'lan')
  expect(view.closeDocPreview).toHaveBeenCalledWith(grantId)
  first.requests[1].resolve(document)
  await pending
  expect(view.replyDocPreview).not.toHaveBeenCalled()

  const reopening = preview.serve(source, logical)
  replacement.requests[0].resolve(document)
  const { preview: reopened } = await reopening
  expect(reopened?.grantId).toMatch(/^[a-f0-9]{32}$/)
  expect(reopened?.grantId).not.toBe(grantId)
  preview.dispose()
})

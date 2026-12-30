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
    replyDocPreview: vi.fn(
      async (
        _requestId: string,
        _status: number,
        _contentType: string,
        _byteCount: number,
        _contentRange: string | null,
        _contentBase64: string
      ) => {}
    )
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

it('requires the approved entry digest before granting workspace-wide reads', async () => {
  const rejected = createFakeRpcClient()
  const rejectedView = createView()
  const rejectedPreview = createShellDocPreview(rejectedView)
  const rejectedOpening = rejectedPreview.serve(
    { ...source, allowWorkspaceResources: true, approvedEntrySha256: '0'.repeat(64) },
    rejected
  )
  expect(rejected.requests).toHaveLength(1)
  rejected.requests[0].resolve(document)
  expect(await rejectedOpening).toEqual({ preview: null })
  expect(rejectedView.closeDocPreview).toHaveBeenCalledTimes(1)

  const approved = createFakeRpcClient()
  const approvedPreview = createShellDocPreview(createView())
  const approvedOpening = approvedPreview.serve(
    {
      ...source,
      allowWorkspaceResources: true,
      approvedEntrySha256: 'a8333b42ea5f005af74fe8cdc986afd92527ba63fde59fdb54a8167041b804e8'
    },
    approved
  )
  approved.requests[0].resolve(document)
  expect(await approvedOpening).not.toEqual({ preview: null })
  approvedPreview.dispose()
})

it('keeps serving the approved entry snapshot for reload, HEAD and range requests', async () => {
  const client = createFakeRpcClient()
  const view = createView()
  const preview = createShellDocPreview(view)
  const opening = preview.serve(
    {
      ...source,
      allowWorkspaceResources: true,
      approvedEntrySha256: 'a8333b42ea5f005af74fe8cdc986afd92527ba63fde59fdb54a8167041b804e8'
    },
    client
  )
  client.requests[0].resolve(document)
  const { preview: opened } = await opening
  const grantId = opened!.grantId
  const args = {
    grantId,
    relativePath: 'reports/index.html'
  }
  await preview.read({ ...args, requestId: 'first', method: 'GET' }, client)
  await preview.read({ ...args, requestId: 'reload', method: 'GET' }, client)
  await preview.read({ ...args, requestId: 'head', method: 'HEAD' }, client)
  await preview.read({ ...args, requestId: 'range', method: 'GET', range: 'bytes=0-3' }, client)
  expect(client.requests).toHaveLength(1)
  const fullBody = Buffer.from('<h1>Report</h1>').toString('base64')
  expect(view.replyDocPreview.mock.calls.map((call) => call[5])).toEqual([
    fullBody,
    fullBody,
    '',
    Buffer.from('<h1>').toString('base64')
  ])
  expect(view.replyDocPreview.mock.calls[3]).toEqual([
    'range',
    206,
    'text/html; charset=utf-8',
    4,
    'bytes 0-3/15',
    Buffer.from('<h1>').toString('base64')
  ])
  preview.dispose()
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

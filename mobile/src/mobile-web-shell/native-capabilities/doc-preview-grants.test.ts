import { expect, it } from 'vitest'
import type {
  MobileDocPreviewRequest,
  MobileDocPreviewResponse
} from '../../../modules/orca-mobile-web-shell/src/doc-preview'
import { mobileBrowserDocumentPath } from '../../browser/pane-view/browser-url'
import {
  docPreviewParamsSchema,
  docPreviewResultSchema
} from '../bridge/native-capabilities/bridge-doc-preview-verb'
import { createMobileDocPreviewGrants } from './doc-preview-grants'

const grantId = '0123456789abcdef0123456789abcdef'
const anotherGrant = 'fedcba9876543210fedcba9876543210'
const entryRelativePath = 'reports/index.html'
const baseRequest: MobileDocPreviewRequest = {
  requestId: 'test',
  grantId,
  relativePath: 'reports/figures/01.svg',
  method: 'GET'
}

it('binds a resource to its original workspace, directory and live grant', async () => {
  const grants = createMobileDocPreviewGrants()
  expect(grants.open(grantId, { worktreeId: 'one', entryRelativePath })).toBe(true)
  expect(grants.open(anotherGrant, { worktreeId: 'two', entryRelativePath: 'summary.html' })).toBe(
    false
  )
  const response: MobileDocPreviewResponse = {
    status: 200,
    contentType: 'image/svg+xml',
    byteCount: 0,
    contentBase64: ''
  }
  const serve = async ({ worktreeId }: { worktreeId: string }, root: string | null) => {
    expect(worktreeId).toBe('one')
    expect(root).toBe('reports')
    return response
  }
  expect(await grants.read(baseRequest, serve)).toEqual(response)
  for (const request of [
    { ...baseRequest, grantId: anotherGrant },
    { ...baseRequest, relativePath: 'reports-old/secret.svg' },
    { ...baseRequest, relativePath: 'reports/../secret.svg' },
    { ...baseRequest, relativePath: 'reports/C:/secret.svg' },
    { ...baseRequest, relativePath: '/reports/secret.svg' }
  ]) {
    expect(await grants.read(request, serve)).toBeNull()
  }
  const pending = grants.read(baseRequest, async (_, __, signal) => {
    await Promise.resolve()
    expect(signal.aborted).toBe(true)
    return response
  })
  grants.close(grantId)
  expect(await pending).toBeNull()
  expect(grants.open(anotherGrant, { worktreeId: 'two', entryRelativePath: 'summary.html' })).toBe(
    true
  )
  expect(await grants.read(baseRequest, serve)).toBeNull()
})

it('maps encoded HTML file URLs only inside the current workspace on the execution host', () => {
  expect(mobileBrowserDocumentPath('file:///work/root/chart%23one.HTM#plot', '/work/root')).toBe(
    'chart#one.HTM'
  )
  expect(mobileBrowserDocumentPath('file:///c:/WORK/Charts/index.html', 'C:\\work')).toBe(
    'Charts/index.html'
  )
  expect(
    mobileBrowserDocumentPath(
      'file://fileserver/Share/WORK/%E6%8A%A5%E8%A1%A8%20Q4.html',
      '\\\\fileserver\\share\\work'
    )
  ).toBe('报表 Q4.html')
  expect(mobileBrowserDocumentPath('file:///work/cafe%CC%81/index.html', '/work/café')).toBeNull()
  for (const url of [
    'https://localhost/work/root/index.html',
    'file://elsewhere/work/root/index.html',
    'file:///work/root-old/index.html',
    'file:///work/root/%2e%2e/root/index.html',
    'file:///work/root/dir%2findex.html',
    'file:///work/root/dir%5cindex.html',
    'file:///work/root/index.html%00',
    'file:///work/root/index.svg'
  ]) {
    expect(mobileBrowserDocumentPath(url, '/work/root')).toBeNull()
  }
})

it('rejects preview URLs outside the grant and unsafe entry names', () => {
  for (const url of [
    'orca-mobile-web://shell/',
    'https://shell.orca-mobile-web.invalid/',
    `orca-mobile-preview://${anotherGrant}/index.html`
  ]) {
    expect(docPreviewResultSchema.safeParse({ preview: { grantId, url } }).success).toBe(false)
  }
  for (const entryRelativePath of [
    '../index.html',
    '//index.html',
    'dir\\index.html',
    'd:/index.html'
  ]) {
    expect(
      docPreviewParamsSchema.safeParse({ action: 'open', worktreeId: 'one', entryRelativePath })
        .success
    ).toBe(false)
  }
})

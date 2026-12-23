import { expect, it } from 'vitest'
import type {
  MobileDocPreviewRequest,
  MobileDocPreviewResponse
} from '../../../modules/orca-mobile-web-shell/src/doc-preview'
import {
  docPreviewParamsSchema,
  docPreviewResultSchema
} from '../bridge/native-capabilities/bridge-doc-preview-verb'
import { createMobileDocPreviewGrants, encodeMobileDocPreviewEntry } from './doc-preview-grants'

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

it('requires confirmation before a root-level document reads across the workspace', async () => {
  const response: MobileDocPreviewResponse = {
    status: 200,
    contentType: 'text/javascript; charset=utf-8',
    byteCount: 0,
    contentBase64: ''
  }
  const restricted = createMobileDocPreviewGrants()
  expect(restricted.open(grantId, { worktreeId: 'one', entryRelativePath: 'index.html' })).toBe(
    true
  )
  expect(
    await restricted.read({ ...baseRequest, relativePath: 'app.js' }, async () => response)
  ).toBeNull()
  expect(
    await restricted.read({ ...baseRequest, relativePath: 'index.html' }, async () => response)
  ).toEqual(response)

  const approved = createMobileDocPreviewGrants()
  expect(
    approved.open(grantId, {
      worktreeId: 'one',
      entryRelativePath: 'index.html',
      allowWorkspaceResources: true
    })
  ).toBe(true)
  expect(
    await approved.read({ ...baseRequest, relativePath: 'app.js' }, async () => response)
  ).toEqual(response)
})

it('requires an approved entry digest when workspace-wide resources are requested', () => {
  const open = {
    action: 'open' as const,
    worktreeId: 'one',
    entryRelativePath: 'index.html'
  }
  expect(docPreviewParamsSchema.safeParse({ ...open, allowWorkspaceResources: true }).success).toBe(
    false
  )
  expect(
    docPreviewParamsSchema.safeParse({
      ...open,
      allowWorkspaceResources: true,
      approvedEntrySha256: 'a'.repeat(64)
    }).success
  ).toBe(true)
  expect(
    docPreviewParamsSchema.safeParse({ ...open, approvedEntrySha256: 'not-hex' }).success
  ).toBe(false)
})

it('rejects preview URLs outside the grant and unsafe entry names', () => {
  for (const url of [
    `orca-mobile-preview://${grantId}/index.html`,
    `https://${grantId}.orca-mobile-preview.invalid/index.html`
  ]) {
    expect(docPreviewResultSchema.safeParse({ preview: { grantId, url } }).success).toBe(true)
  }
  for (const url of [
    'orca-mobile-web://shell/',
    'https://shell.orca-mobile-web.invalid/',
    `orca-mobile-preview://${anotherGrant}/index.html`,
    `https://${anotherGrant}.orca-mobile-preview.invalid/index.html`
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
      createMobileDocPreviewGrants().open(grantId, { worktreeId: 'one', entryRelativePath })
    ).toBe(false)
  }
  expect(encodeMobileDocPreviewEntry('reports/my file.html')).toBe('reports/my%20file.html')
  expect(encodeMobileDocPreviewEntry('reports/not-html.js')).toBeNull()
  expect(encodeMobileDocPreviewEntry(`${'é'.repeat(1400)}.html`)).toBeNull()
})

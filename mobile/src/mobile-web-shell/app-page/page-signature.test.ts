import { createPrivateKey, sign } from 'node:crypto'
import { expect, test } from 'vitest'
import { newPageKey } from '../../../../config/scripts/build/mobile-web-app/sign-mobile-web-bundle.mjs'
import { computeMobileWebBundleId } from '../../../../src/shared/mobile-web-bundle/manifest-contract'
import { mobileWebPageStatement } from '../../../../src/shared/mobile-web-bundle/page-statement'
import { MobileWebBundleManifestReadSchema } from '../../transport/web-bundle/mobile-web-bundle-reply-schemas'
import { isPageSigned, validSignatures } from './page-signature'

const asset = (path: string, sha: string) => ({
  path,
  sha256: sha.repeat(64),
  byteLength: 10,
  contentType: 'text/javascript; charset=utf-8'
})
const assets = [asset('assets/a.js', 'a'), asset('index.html', 'b')]
const unsigned = {
  schemaVersion: 1 as const,
  buildId: computeMobileWebBundleId(assets),
  desktopVersion: '1.5.0',
  minCompatibleRuntimeProtocolVersion: 3,
  runtimeProtocolVersion: 9,
  pageVersion: 7,
  entrypoint: 'index.html',
  totalBytes: 20,
  assets,
  routes: [{ pathname: '/h/[hostId]', grants: ['navigate'], canOwnHostArea: true as const }],
  app: {
    assets: [asset('assets/c.js', 'c')],
    routes: [{ pathname: '/', grants: ['navigate', 'native.app.act'] }]
  }
}

const orca = newPageKey()
const stranger = newPageKey()
const keys = [{ id: 'orca', publicKey: orca.publicKey }]

function signedBy(privateKey: string, keyId = 'orca') {
  const key = createPrivateKey({
    key: Buffer.concat([
      Buffer.from('302e020100300506032b657004220420', 'hex'),
      Buffer.from(privateKey, 'base64')
    ]),
    format: 'der',
    type: 'pkcs8'
  })
  const statement = Buffer.from(mobileWebPageStatement(unsigned), 'utf8')
  return [{ version: 1, keyId, signature: sign(null, statement, key).toString('base64') }]
}
const signed = { ...unsigned, signatures: signedBy(orca.privateKey) }
const accepted = (manifest: unknown): boolean =>
  isPageSigned(MobileWebBundleManifestReadSchema.parse(manifest), keys)

test('a page keeps only the signatures that verified, so withdrawing its key drops it', () => {
  const both = [...keys, { id: 'next', publicKey: stranger.publicKey }]
  const forged = { ...signed.signatures[0], keyId: 'next' }
  const manifest = MobileWebBundleManifestReadSchema.parse({
    ...signed,
    signatures: [forged, ...signed.signatures]
  })
  expect(validSignatures(manifest, both).map(({ keyId }) => keyId)).toEqual(['orca'])
})

test('only a page Orca signed, unchanged since, may draw the app itself', () => {
  expect(accepted(signed)).toBe(true)
  // A signature an older app cannot check yet does not spoil the one it can.
  expect(
    accepted({
      ...signed,
      signatures: [{ version: 2, keyId: 'orca', signature: 'x' }, ...signed.signatures]
    })
  ).toBe(true)

  expect(accepted(unsigned)).toBe(false)
  expect(accepted({ ...unsigned, signatures: signedBy(stranger.privateKey) })).toBe(false)
  expect(accepted({ ...unsigned, signatures: signedBy(stranger.privateKey, 'stranger') })).toBe(
    false
  )

  const swappedFile = [asset('assets/a.js', 'd'), asset('index.html', 'b')]
  const changes = [
    { assets: swappedFile, buildId: computeMobileWebBundleId(swappedFile) },
    { app: { ...unsigned.app, assets: [asset('assets/c.js', 'd')] } },
    { app: { ...unsigned.app, routes: [{ pathname: '/', grants: ['native.clipboard.read'] }] } },
    { routes: [{ ...unsigned.routes[0], grants: ['navigate', 'native.app.act'] }] },
    { routes: [{ ...unsigned.routes[0], optionalGrants: ['native.app.act'] }] },
    { desktopVersion: '9.9.9' },
    { minCompatibleRuntimeProtocolVersion: 0 },
    { runtimeProtocolVersion: 99 },
    { pageVersion: 8 }
  ]
  for (const change of changes) {
    expect(accepted({ ...signed, ...change }), JSON.stringify(change).slice(0, 80)).toBe(false)
  }
})

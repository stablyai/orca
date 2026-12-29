import nacl from 'tweetnacl'
import {
  MOBILE_WEB_PAGE_STATEMENT_VERSION,
  mobileWebPageStatement
} from '../../../../src/shared/mobile-web-bundle/page-statement'
import { decodeBase64Bytes } from '../../transport/encryption/base64-byte-codec'
import type { MobileWebBundleManifestRead } from '../../transport/web-bundle/mobile-web-bundle-reply-schemas'

type PageKey = { readonly id: string; readonly publicKey: string }

/**
 * Public halves of the keys the release workflow signs pages with. To change keys, ship the new one here first and
 * sign with both until every phone has it. Taking one out makes phones drop the pages only it signed.
 */
const RELEASE_KEYS: readonly PageKey[] = [
  { id: 'orca-2026', publicKey: 'hslIizOuJ08jcgJpbJ1txz89gn52aLY6fDqC5oe6FZI=' }
]

const testKey = process.env.EXPO_PUBLIC_ORCA_PAGE_TEST_KEY ?? ''

const pageKeys: readonly PageKey[] =
  testKey === '' ? RELEASE_KEYS : [...RELEASE_KEYS, { id: 'test', publicKey: testKey }]

type PageSignature = NonNullable<MobileWebBundleManifestRead['signatures']>[number]

/** The signatures on this page that one of `keys` really made. */
export function validSignatures(
  manifest: MobileWebBundleManifestRead,
  keys: readonly PageKey[] = pageKeys
): PageSignature[] {
  const { app, signatures, desktopVersion } = manifest
  if (app === undefined || signatures === undefined || desktopVersion === undefined) {
    return []
  }
  const candidates = signatures.flatMap((made) => {
    const key = keys.find(({ id }) => id === made.keyId)
    return made.version === MOBILE_WEB_PAGE_STATEMENT_VERSION && key !== undefined
      ? [{ made, publicKey: key.publicKey }]
      : []
  })
  if (candidates.length === 0) {
    return []
  }
  const statement = new TextEncoder().encode(
    mobileWebPageStatement({ ...manifest, app, desktopVersion, routes: manifest.routes ?? [] })
  )
  return candidates.flatMap(({ made, publicKey }) => {
    try {
      return nacl.sign.detached.verify(
        statement,
        decodeBase64Bytes(made.signature),
        decodeBase64Bytes(publicKey)
      )
        ? [made]
        : []
    } catch {
      return []
    }
  })
}

/** Whether Orca's own release made this page. A page without that may draw only its own computer's screens. */
export function isPageSigned(
  manifest: MobileWebBundleManifestRead,
  keys: readonly PageKey[] = pageKeys
): boolean {
  return validSignatures(manifest, keys).length > 0
}

/** Cheap enough for a launch: the page was checked in full before it was saved, so only a withdrawn key matters. */
export function isPageKeyTrusted(manifest: MobileWebBundleManifestRead): boolean {
  return manifest.signatures?.some(({ keyId }) => pageKeys.some(({ id }) => id === keyId)) === true
}

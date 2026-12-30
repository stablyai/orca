// Signs out/mobile-web so phones let it draw the app's own screens (Home, Settings) for every computer.
//   node sign-mobile-web-bundle.mjs --new-key          prints a key pair
//   node sign-mobile-web-bundle.mjs [bundleDir]        signs with ORCA_MOBILE_PAGE_SIGNING_KEYS ("id:private,id2:private2"),
//                                                      as version ORCA_MOBILE_PAGE_VERSION when that is set
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto'
import { rename, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as esbuild from 'esbuild'
import { isDirectInvocation } from '../../tool-invocation/script-entry-detection.mjs'
import { assertMobileWebManifestMatchesContract } from './mobile-web-manifest-contract.mjs'

const { MOBILE_WEB_BUNDLE_DIR, assertMobileWebBundleBuilt } = createRequire(import.meta.url)(
  '../../desktop-distribution/runtime-verification/verify-packaged-mobile-web-bundle.cjs'
)
const STATEMENT = fileURLToPath(
  new URL('../../../../src/shared/mobile-web-bundle/page-statement.ts', import.meta.url)
)
// Node reads ed25519 keys wrapped; phones and the secret hold the bare 32 bytes.
const PRIVATE_KEY_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex')

async function loadStatement() {
  const { outputFiles } = await esbuild.build({
    entryPoints: [STATEMENT],
    bundle: true,
    write: false,
    format: 'esm',
    platform: 'node',
    logLevel: 'silent'
  })
  const source = Buffer.from(outputFiles[0].contents).toString('base64')
  return import(`data:text/javascript;base64,${source}`)
}

function privateKeyOf(base64) {
  const seed = Buffer.from(base64, 'base64')
  if (seed.byteLength !== 32) {
    throw new Error('[sign-mobile-web-bundle] a private key is 32 bytes in base64')
  }
  return createPrivateKey({
    key: Buffer.concat([PRIVATE_KEY_PREFIX, seed]),
    format: 'der',
    type: 'pkcs8'
  })
}

export function parseSigningKeys(text) {
  return text
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')
    .map((entry) => {
      const [keyId, privateKey] = entry.split(':')
      if (!keyId || !privateKey) {
        throw new Error('[sign-mobile-web-bundle] keys are written as id:private,id2:private2')
      }
      return { keyId, privateKey }
    })
}

export function newPageKey() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const bare = (key, type) => key.export({ format: 'der', type }).subarray(-32).toString('base64')
  return { privateKey: bare(privateKey, 'pkcs8'), publicKey: bare(publicKey, 'spki') }
}

/** Signs the manifest in place; the files it lists are left alone, so its build id stays. */
export async function signMobileWebBundle({
  bundleDir = MOBILE_WEB_BUNDLE_DIR,
  keys,
  version: as
}) {
  const built = assertMobileWebBundleBuilt(bundleDir)
  const manifest = as ? { ...built, desktopVersion: as } : built
  if (manifest.app === undefined) {
    throw new Error("[sign-mobile-web-bundle] this build has none of the app's own screens")
  }
  const { MOBILE_WEB_PAGE_STATEMENT_VERSION: version, mobileWebPageStatement } =
    await loadStatement()
  const statement = Buffer.from(mobileWebPageStatement(manifest), 'utf8')
  const signatures = keys.map(({ keyId, privateKey }) => {
    const key = privateKeyOf(privateKey)
    const signature = sign(null, statement, key)
    if (!verify(null, statement, createPublicKey(key), signature)) {
      throw new Error(`[sign-mobile-web-bundle] ${keyId} did not verify its own signature`)
    }
    return { version, keyId, signature: signature.toString('base64') }
  })
  const signed = { ...manifest, signatures }
  await assertMobileWebManifestMatchesContract(signed)
  const path = join(bundleDir, 'manifest.json')
  await writeFile(`${path}.tmp`, `${JSON.stringify(signed, null, 2)}\n`, 'utf8')
  await rename(`${path}.tmp`, path)
  return signed
}

if (isDirectInvocation(import.meta.url, process.argv[1])) {
  if (process.argv[2] === '--new-key') {
    console.log(JSON.stringify(newPageKey(), null, 2))
  } else {
    const keys = parseSigningKeys(process.env.ORCA_MOBILE_PAGE_SIGNING_KEYS ?? '')
    if (keys.length === 0) {
      console.error('[sign-mobile-web-bundle] ORCA_MOBILE_PAGE_SIGNING_KEYS is not set')
      process.exit(1)
    }
    const bundleDir = process.argv[2] ?? MOBILE_WEB_BUNDLE_DIR
    const version = process.env.ORCA_MOBILE_PAGE_VERSION
    const { buildId, desktopVersion } = await signMobileWebBundle({ bundleDir, keys, version })
    console.log(
      `[sign-mobile-web-bundle] OK — ${buildId} (${desktopVersion}) signed by ${keys.map(({ keyId }) => keyId).join(', ')}`
    )
  }
}

import { createPrivateKey, createPublicKey, generateKeyPair, X509Certificate } from 'node:crypto'
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { getAppEnvironment } from '../../../../../shared/app-lifecycle/app-environment'
import { buildGatewayClientCsr } from './gateway-client-csr'
import { adoptLegacyGatewayDir } from '../../../../credential-gateway/credential-gateway-legacy-dir'
import { setGatewayGitRewrites } from '../../../../git/command-runner/git-environment/credential-gateway-git-rewrites'

/** Where this host keeps its gateway client identity: a key that never leaves it, the coordinator's
 *  certificate for it, the CA the credential gateway's own certificate chains to, and the credential gateway address. */
let storeDirReady: Promise<string> | null = null
function storeDir(): Promise<string> {
  storeDirReady ??= adoptLegacyGatewayDir(
    getAppEnvironment().getPath('userData'),
    'relay-client',
    'credential-gateway-client'
  )
  return storeDirReady
}

const KEY = 'key.pem'
const CERT = 'cert.pem'
const CA = 'ca.pem'
const META = 'gateway.json'
// Its name before the rename to credential gateway, read until this host's coordinator writes anew.
const LEGACY_META = 'relay.json'

async function readText(name: string): Promise<string | null> {
  return readFile(join(await storeDir(), name), 'utf8').catch(() => null)
}

/** Written beside the old file and renamed over it, owner-only. */
async function writePrivate(name: string, text: string): Promise<void> {
  const dir = await storeDir()
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const temp = join(dir, `.${name}.${process.pid}.tmp`)
  await writeFile(temp, text, { mode: 0o600 })
  await chmod(temp, 0o600)
  await rename(temp, join(dir, name))
}

/** Writes a non-secret config file beside the credential gateway identity (owner-only like the rest). */
export async function writeGatewayClientFile(name: 'npmrc', text: string): Promise<string> {
  await writePrivate(name, text)
  return join(await storeDir(), name)
}

const generate = promisify(generateKeyPair)

/** This host's key, made once (EC P-256). */
async function hostKey() {
  const saved = await readText(KEY)
  if (saved) {
    return createPrivateKey(saved)
  }
  const { privateKey } = await generate('ec', { namedCurve: 'prime256v1' })
  await writePrivate(KEY, privateKey.export({ type: 'pkcs8', format: 'pem' }).toString())
  return privateKey
}

export async function gatewayClientCsr(): Promise<{ csrPem: string }> {
  const privateKey = await hostKey()
  return {
    csrPem: buildGatewayClientCsr(privateKey, createPublicKey(privateKey), 'orca-host')
  }
}

type GatewayMeta = { gatewayUrl: string; issuer: string }

function parseMeta(text: string | null): GatewayMeta | null {
  if (!text) {
    return null
  }
  try {
    const value: unknown = JSON.parse(text)
    if (typeof value !== 'object' || value === null || !('issuer' in value)) {
      return null
    }
    const url =
      'gatewayUrl' in value ? value.gatewayUrl : 'relayUrl' in value ? value.relayUrl : null
    return typeof url === 'string' && typeof value.issuer === 'string'
      ? { gatewayUrl: url, issuer: value.issuer }
      : null
  } catch {
    return null
  }
}

async function readMeta(): Promise<GatewayMeta | null> {
  return parseMeta((await readText(META)) ?? (await readText(LEGACY_META)))
}

/**
 * Stores the coordinator's certificate for this host's key. Only the coordinator that first set
 * this host's gateway may replace it, so a second paired Orca cannot point this host's agents at
 * another gateway; the certificate must be for this host's own key.
 */
export async function putGatewayClientCert(
  input: { certPem: string; caPem: string; gatewayUrl: string },
  issuer: string
): Promise<{ notAfter: string }> {
  const current = await readMeta()
  if (current && current.issuer !== issuer) {
    throw new Error('This host takes its gateway from another coordinator.')
  }
  const cert = new X509Certificate(input.certPem)
  const ca = new X509Certificate(input.caPem)
  const key = await hostKey()
  if (!cert.checkPrivateKey(key)) {
    throw new Error('The certificate is not for this host’s key.')
  }
  if (!cert.checkIssued(ca) || !cert.verify(ca.publicKey)) {
    throw new Error('The certificate is not signed by the credential gateway CA sent with it.')
  }
  const url = new URL(input.gatewayUrl)
  if (url.protocol !== 'https:') {
    throw new Error(
      'The credential gateway address must be https: the client certificate only works over TLS.'
    )
  }
  await writePrivate(CERT, input.certPem)
  await writePrivate(CA, input.caPem)
  await writePrivate(META, JSON.stringify({ gatewayUrl: url.toString(), issuer }))
  await rm(join(await storeDir(), LEGACY_META), { force: true })
  return { notAfter: new Date(cert.validTo).toISOString() }
}

/** For the host's gateway forwarder: the files and address, once a coordinator has set them. */
export async function gatewayClientMaterial(): Promise<{
  certPath: string
  keyPath: string
  caPath: string
  gatewayUrl: string
} | null> {
  const meta = await readMeta()
  if (!meta || !(await readText(CERT))) {
    return null
  }
  const dir = await storeDir()
  return {
    certPath: join(dir, CERT),
    keyPath: join(dir, KEY),
    caPath: join(dir, CA),
    gatewayUrl: meta.gatewayUrl
  }
}

/**
 * Forgets which coordinator set this host's gateway (and its certificate), keeping the key: for the
 * host's owner when its coordinator changed or was paired again under a new device.
 */
export async function resetGatewayClient(): Promise<void> {
  const dir = await storeDir()
  await Promise.all(
    [META, LEGACY_META, CERT, CA].map((name) => rm(join(dir, name), { force: true }))
  )
  // Orca's own git goes direct again.
  setGatewayGitRewrites(null)
}

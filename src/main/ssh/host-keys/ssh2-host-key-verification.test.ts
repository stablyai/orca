import { mkdir, mkdtemp, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client, Server, utils, type ConnectConfig } from 'ssh2'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { parseSshGOutput } from '../config/ssh-g-config-resolution'
import { hostKeyFingerprintOf } from './ssh-host-key-verifier'
import {
  getSshHostKeyStoreFile,
  initSshHostKeyStoreFile,
  isTrusted,
  trustHostKey
} from './ssh-host-key-store'
import {
  installSsh2HostKeyVerification,
  readHostKeyTrustSources
} from './ssh2-host-key-verification'

const HOST = 'build-01'

function ed25519Key(seed: string) {
  const keyType = 'ssh-ed25519'
  const length = Buffer.alloc(4)
  length.writeUInt32BE(keyType.length, 0)
  const key = Buffer.concat([length, Buffer.from(keyType), Buffer.from(seed.padEnd(32, '.'))])
  return { host: HOST, port: 22, keyType, key }
}

const PINNED = ed25519Key('pinned')
const CHANGED = ed25519Key('changed')

let directory: string
let storeFile: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'orca-host-key-verification-'))
  const dataFile = join(directory, 'orca-data.json')
  storeFile = getSshHostKeyStoreFile(dataFile)
  initSshHostKeyStoreFile(dataFile)
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

/** A directory at the store path fails reads on every OS, unlike chmod. */
async function whileStoreIsUnreadable<T>(read: () => Promise<T>): Promise<T> {
  const aside = `${storeFile}.aside`
  await rename(storeFile, aside)
  await mkdir(storeFile)
  try {
    return await read()
  } finally {
    await rmdir(storeFile)
    await rename(aside, storeFile)
  }
}

async function offerKey(
  offered: Buffer,
  options: { strictHostKeyChecking?: string; storeUnreadable?: boolean } = {}
) {
  const resolved = parseSshGOutput(
    [
      `hostname ${HOST}`,
      `userknownhostsfile ${join(directory, 'known_hosts')}`,
      `stricthostkeychecking ${options.strictHostKeyChecking ?? 'ask'}`
    ].join('\n')
  )
  const config: ConnectConfig = { host: HOST, port: 22 }
  const verdict = await installSsh2HostKeyVerification(config, {
    target: { id: 't', label: HOST, host: HOST, port: 22, username: 'dev' },
    hostKeyResolved: resolved,
    loadTrustSources: () => {
      const read = () => readHostKeyTrustSources(resolved, false)
      return options.storeUnreadable ? whileStoreIsUnreadable(read) : read()
    },
    isCurrentAttempt: () => true,
    onAcceptedFingerprint: () => {}
  })
  const accepted = await new Promise<boolean>((resolve) => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: installSsh2HostKeyVerification always sets the callback form of ssh2's verifier union.
    const verify = config.hostVerifier as (key: Buffer, done: (ok: boolean) => void) => void
    verify(offered, resolve)
  })
  // Recording is fire-and-forget; another write drains the same queue.
  await trustHostKey({ ...PINNED, host: 'queue-drain' })
  return { accepted, outcome: verdict.rejection?.outcome ?? null }
}

describe('Orca host key store evidence', () => {
  it('never replaces a pinned key after the store could not be read', async () => {
    await trustHostKey(PINNED)

    expect(await offerKey(CHANGED.key, { storeUnreadable: true })).toEqual({
      accepted: true,
      outcome: null
    })

    expect(await isTrusted(PINNED)).toBe('match')
    expect(await offerKey(CHANGED.key)).toEqual({ accepted: false, outcome: 'mismatch' })
  })

  it('still rejects under StrictHostKeyChecking=yes when the store could not be read', async () => {
    await trustHostKey(PINNED)

    expect(
      await offerKey(CHANGED.key, { storeUnreadable: true, strictHostKeyChecking: 'true' })
    ).toEqual({ accepted: false, outcome: 'unknown' })
  })
})

function generateUsableEd25519KeyPair(): { private: string; public: string; blob: Buffer } {
  // ssh2 writes an unreadable ed25519 key whenever its public half starts with a zero byte.
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const pair = utils.generateKeyPairSync('ed25519')
    const parsed = utils.parseKey(pair.private)
    if (!(parsed instanceof Error)) {
      return { ...pair, blob: parsed.getPublicSSH() }
    }
  }
  throw new Error('Failed to generate a readable ed25519 test key pair')
}

describe('non-default port host key negotiation', () => {
  const port22Ed25519 = generateUsableEd25519KeyPair()
  const serverEd25519 = generateUsableEd25519KeyPair()
  const serverEcdsa = utils.generateKeyPairSync('ecdsa', { bits: 256 })
  const parsedServerEcdsa = utils.parseKey(serverEcdsa.private)
  if (parsedServerEcdsa instanceof Error) {
    throw parsedServerEcdsa
  }
  const serverEcdsaBlob = parsedServerEcdsa.getPublicSSH()
  const serverEcdsaFingerprint = hostKeyFingerprintOf(serverEcdsaBlob)

  let server: Server
  let serverPort: number

  beforeAll(async () => {
    server = new Server({ hostKeys: [serverEd25519.private, serverEcdsa.private] }, (client) => {
      client.on('authentication', (ctx) => ctx.accept())
      client.on('ready', () => client.end())
      client.on('error', () => {})
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    serverPort = typeof address === 'object' && address ? address.port : 0
  })

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  })

  async function dialDualKeyServer(knownHostsContents: string) {
    const knownHostsFile = join(directory, 'known_hosts')
    await writeFile(knownHostsFile, knownHostsContents, 'utf8')
    const resolved = parseSshGOutput(
      [
        'hostname 127.0.0.1',
        `port ${serverPort}`,
        `userknownhostsfile ${knownHostsFile}`,
        'globalknownhostsfile none',
        'stricthostkeychecking yes'
      ].join('\n')
    )
    const config: ConnectConfig = { host: '127.0.0.1', port: serverPort, username: 'dev' }
    let acceptedFingerprint: string | null = null
    const verdict = await installSsh2HostKeyVerification(config, {
      target: {
        id: 't',
        label: 'local-alt-port',
        host: '127.0.0.1',
        port: serverPort,
        username: 'dev'
      },
      hostKeyResolved: resolved,
      loadTrustSources: () => readHostKeyTrustSources(resolved, false),
      isCurrentAttempt: () => true,
      onAcceptedFingerprint: (fingerprint) => {
        acceptedFingerprint = fingerprint
      }
    })
    await new Promise<void>((resolve, reject) => {
      const client = new Client()
      client.on('ready', () => {
        client.end()
        resolve()
      })
      client.on('error', (err) => reject(verdict.rejection ?? err))
      client.connect(config)
    })
    return { acceptedFingerprint, rejection: verdict.rejection }
  }

  it('negotiates the port-qualified known_hosts key instead of a bare port-22 key type on a non-default port', async () => {
    const result = await dialDualKeyServer(
      [
        `127.0.0.1 ${port22Ed25519.public.trim()}`,
        `[127.0.0.1]:${serverPort} ${serverEcdsa.public.trim()}`
      ].join('\n')
    )
    expect(result).toEqual({
      acceptedFingerprint: serverEcdsaFingerprint,
      rejection: null
    })
  })

  it('negotiates an Orca-stored key on a non-default port when known_hosts has a bare port-22 key of another type', async () => {
    await trustHostKey({
      host: '127.0.0.1',
      port: serverPort,
      keyType: 'ecdsa-sha2-nistp256',
      key: serverEcdsaBlob
    })
    const result = await dialDualKeyServer(`127.0.0.1 ${port22Ed25519.public.trim()}\n`)
    expect(result).toEqual({
      acceptedFingerprint: serverEcdsaFingerprint,
      rejection: null
    })
  })

  it('checks the server against its bare-host key when that line is the only evidence', async () => {
    const result = await dialDualKeyServer(`127.0.0.1 ${serverEcdsa.public.trim()}\n`)
    expect(result).toEqual({
      acceptedFingerprint: serverEcdsaFingerprint,
      rejection: null
    })
  })

  it('skips a revoked Orca-stored key type so negotiation selects a trusted alternative', async () => {
    await trustHostKey({
      host: '127.0.0.1',
      port: serverPort,
      keyType: 'ssh-ed25519',
      key: serverEd25519.blob
    })
    const result = await dialDualKeyServer(
      [
        `@revoked 127.0.0.1 ${serverEd25519.public.trim()}`,
        `[127.0.0.1]:${serverPort} ${serverEcdsa.public.trim()}`
      ].join('\n')
    )
    expect(result).toEqual({
      acceptedFingerprint: serverEcdsaFingerprint,
      rejection: null
    })
  })
})

import { mkdir, mkdtemp, rename, rm, rmdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ConnectConfig } from 'ssh2'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { parseSshGOutput } from '../config/ssh-g-config-resolution'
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

  it('records first contact when the store does not exist yet', async () => {
    expect(await offerKey(PINNED.key)).toEqual({ accepted: true, outcome: null })
    expect(await isTrusted(PINNED)).toBe('match')
  })
})

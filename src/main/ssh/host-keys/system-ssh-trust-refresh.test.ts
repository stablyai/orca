import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as ssh2 from 'ssh2'
import { afterEach, expect, it, vi } from 'vitest'
import * as durable from '../../filesystem/durable-file-write'
import * as sidecars from '../../filesystem/sidecar-snapshot-file'
import { parseSshGOutput } from '../config/ssh-g-config-resolution'
import { refreshSystemSshTrust } from '../system-transport/system-ssh-args'
import { initSshHostKeyStoreFile, loadTrustedHostKeys, trustHostKey } from './ssh-host-key-store'
import { hostKeyFingerprintOf } from './ssh-host-key-verifier'
import * as knownHosts from './ssh-known-hosts-source'
import { pinSystemSshHostKey, rememberApprovedHostKey } from './system-ssh-host-key-pin'

const cleanups: (() => void)[] = []

afterEach(() => {
  vi.restoreAllMocks()
  while (cleanups.length) {
    cleanups.pop()!()
  }
})

it('fails closed on disconnect or timeout while resolving global known_hosts paths', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-pins-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  initSshHostKeyStoreFile(join(dir, 'data.json'))
  const resolved = parseSshGOutput('userknownhostsfile none\nglobalknownhostsfile offline second')
  const blocked = Promise.withResolvers<string[]>()
  const deadline = new AbortController()
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal)
  vi.spyOn(knownHosts, 'resolveKnownHostsFileList').mockImplementation(async (paths) =>
    paths.includes('offline') ? blocked.promise : []
  )
  const prepare = (signal: AbortSignal) =>
    pinSystemSshHostKey({ host: 'test', port: 22 }, resolved, 'ssh', signal)
  try {
    const attempt = new AbortController()
    const cancelled = prepare(attempt.signal)
    attempt.abort()
    await expect(cancelled).rejects.toThrow('SSH connection attempt was cancelled')
    const timedOut = prepare(new AbortController().signal)
    deadline.abort()
    await expect(timedOut).rejects.toThrow('Host key verification failed')
  } finally {
    blocked.resolve([])
  }
})

it('cancels an operation blocked on live trust independently of its session', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-live-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  initSshHostKeyStoreFile(join(dir, 'data.json'))
  const resolved = parseSshGOutput('userknownhostsfile none\nglobalknownhostsfile none')
  const session = new AbortController()
  const hostKeyPolicy = await pinSystemSshHostKey(
    { host: 'test', port: 22 },
    resolved,
    'ssh',
    session.signal
  )
  const blocked = Promise.withResolvers<string[]>()
  vi.spyOn(knownHosts, 'resolveKnownHostsFileList').mockReturnValueOnce(blocked.promise)
  const operation = new AbortController()
  try {
    const pending = refreshSystemSshTrust({ hostKeyPolicy }, operation.signal)
    operation.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  } finally {
    blocked.resolve([])
  }
  await expect(refreshSystemSshTrust({ hostKeyPolicy })).resolves.toEqual({ hostKeyPolicy })
})

it('keeps the verified master only for the approved native known_hosts addition', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-native-approval-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  initSshHostKeyStoreFile(join(dir, 'data.json'))
  const file = join(dir, 'known_hosts')
  const config = parseSshGOutput(
    `userknownhostsfile ${file}\nglobalknownhostsfile none\nstricthostkeychecking ask`
  )
  const signal = new AbortController().signal
  const policy = await pinSystemSshHostKey({ host: 'fixture', port: 2222 }, config, 'ssh', signal)
  const fresh = () => ssh2.utils.generateKeyPairSync('ecdsa', { bits: 256 }).public
  const key = fresh()
  const approved = hostKeyFingerprintOf(Buffer.from(key.split(' ')[1]!, 'base64'))
  writeFileSync(file, `[fixture]:2222 ${key}\n`)
  expect((await policy.refreshTrust())?.changed).toBe(true)
  await rememberApprovedHostKey(policy, approved, signal)
  expect(await policy.refreshTrust()).toEqual({ files: [file], changed: false })
  expect((await loadTrustedHostKeys()).records).toEqual([])
  for (const contents of [
    '',
    `[fixture]:2222 ${fresh()}\n`,
    `[fixture]:2222 ${key}\n@revoked [fixture]:2222 ${key}\n`
  ]) {
    writeFileSync(file, contents)
    expect((await policy.refreshTrust())?.changed).toBe(true)
  }
})

it('does not store a session key that differs from the approved fingerprint', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-approval-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  initSshHostKeyStoreFile(join(dir, 'data.json'))
  const resolved = parseSshGOutput('userknownhostsfile none\nglobalknownhostsfile none')
  const signal = new AbortController().signal
  const policy = await pinSystemSshHostKey({ host: 'fixture', port: 22 }, resolved, 'ssh', signal)
  const key = () => ssh2.utils.generateKeyPairSync('ecdsa', { bits: 256 }).public
  const approved = hostKeyFingerprintOf(Buffer.from(key().split(' ')[1]!, 'base64'))
  const sessionFile = join(dir, 'session')
  writeFileSync(sessionFile, `fixture ${key()}\n`)
  await expect(
    rememberApprovedHostKey({ ...policy, sessionFile }, approved, signal)
  ).rejects.toThrow('Host key verification failed')
  expect((await loadTrustedHostKeys()).records).toEqual([])
})

it('requires independent known_hosts trust when pin publication times out', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-pins-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  initSshHostKeyStoreFile(join(dir, 'data.json'))
  const endpoint = { host: 'fixture', port: 22 }
  const pin = ssh2.utils.generateKeyPairSync('ecdsa', { bits: 256 }).public
  await trustHostKey({
    ...endpoint,
    keyType: 'ecdsa-sha2-nistp256',
    key: Buffer.from(pin.split(' ')[1]!, 'base64')
  })
  const known = join(dir, 'known_hosts')
  writeFileSync(known, `fixture ${ssh2.utils.generateKeyPairSync('ecdsa', { bits: 384 }).public}\n`)
  const resolved = parseSshGOutput(`userknownhostsfile ${known}\nglobalknownhostsfile none`)
  const deadline = new AbortController()
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal)
  const blocked = Promise.withResolvers<void>()
  vi.spyOn(durable, 'writeFileDurable').mockImplementation(async () => {
    deadline.abort()
    await blocked.promise
  })
  try {
    const policy = await pinSystemSshHostKey(
      endpoint,
      resolved,
      'ssh',
      new AbortController().signal
    )
    expect(policy.strict).toBe(true)
    const live = await policy.refreshTrust(undefined, join(dir, 'session'))
    expect(live?.files).toEqual([known])
    expect(deadline.signal.aborted).toBe(true)
  } finally {
    blocked.resolve()
  }
})

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), 'orca-client-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  initSshHostKeyStoreFile(join(dir, 'data.json'))
  const endpoint = { host: 'fixture', port: 2222 }
  const prior = join(dir, 'prior')
  const extra = join(dir, 'extra')
  const config = (path: string) =>
    parseSshGOutput(`userknownhostsfile ${path}\nglobalknownhostsfile none`)
  const original = { ...endpoint, resolved: config(prior), configFile: null, ephemeral: false }
  const selected = config(extra)
  const signal = new AbortController().signal
  const sessionFile = join(dir, 'session')
  const prepare = () => pinSystemSshHostKey(endpoint, selected, 'ssh', signal, original)
  return { prior, extra, selected, original, sessionFile, prepare }
}

const fresh = () => ssh2.utils.generateKeyPairSync('ecdsa', { bits: 256 }).public

it('keeps the original CA but denies a selected-client-only CA over existing trust', async () => {
  const { prior, extra, sessionFile, prepare } = fixture()
  const approved = fresh()
  const added = fresh()
  writeFileSync(prior, `[fixture]:2222 ${fresh()}\n@cert-authority [fixture]:2222 ${approved}\n`)
  writeFileSync(
    extra,
    `@cert-authority [fixture]:2222 ${approved}\n@cert-authority [fixture]:2222 ${added}\n`
  )
  const policy = await prepare()
  const live = await policy.refreshTrust(undefined, sessionFile)
  const effective = live?.files.map((p) => readFileSync(p, 'utf8')).join('') ?? ''
  expect(effective).toContain(approved.split(' ')[1])
  expect(effective).not.toContain(added.split(' ')[1])
})

it('preserves distinct plain-key vetoes and file revocations when excluding a CA', async () => {
  const { prior, extra, sessionFile, prepare } = fixture()
  const allowed = fresh()
  const stale = fresh()
  const revoked = fresh()
  writeFileSync(prior, `[fixture]:2222 ${allowed}\n`)
  writeFileSync(
    extra,
    `@cert-authority [fixture]:2222 ${allowed}\n[fixture]:2222 ${stale}\n@revoked [fixture]:2222 ${revoked}\n`
  )
  const live = await (await prepare()).refreshTrust(undefined, sessionFile)
  const effective = live?.files.map((p) => readFileSync(p, 'utf8')).join('') ?? ''
  expect(effective).not.toContain('@cert-authority')
  expect(effective).toContain(`[fixture]:2222 ${allowed}`)
  const vetoes = effective
    .split('\n')
    .filter((line) => line.startsWith('@revoked'))
    .join('\n')
  expect(vetoes).not.toContain(allowed.split(' ')[1])
  expect(vetoes).toContain(stale.split(' ')[1])
  expect(vetoes).toContain(revoked.split(' ')[1])
})

it('ignores an inactive bare key when a port-specific host is known', async () => {
  const { prior, extra, sessionFile, prepare } = fixture()
  writeFileSync(prior, `[fixture]:2222 ${fresh()}\n`)
  writeFileSync(extra, `fixture ${fresh()}\n`)
  const policy = await prepare()
  expect(await policy.refreshTrust(undefined, sessionFile)).toBeUndefined()
})

it('does not confuse an alias with the same name under a port-qualified lookup', async () => {
  const { prior, extra, selected, prepare } = fixture()
  writeFileSync(prior, `[fixture]:2222 ${fresh()}\n`)
  writeFileSync(extra, `fixture ${fresh()}\n`)
  selected.hostKeyAlias = 'fixture'
  await expect(prepare()).rejects.toThrow('Host key verification failed')
})

it('fails on a deadline before a competing pin could be checked', async () => {
  const { sessionFile } = fixture()
  const config = parseSshGOutput('userknownhostsfile none\nglobalknownhostsfile none')
  const signal = new AbortController().signal
  const endpoint = { host: 'fixture', port: 22 }
  const policy = await pinSystemSshHostKey(endpoint, config, 'ssh', signal)
  const key = fresh()
  const competing = Buffer.from(fresh().split(' ')[1]!, 'base64')
  await trustHostKey({ ...endpoint, keyType: 'ecdsa-sha2-nistp256', key: competing })
  writeFileSync(sessionFile, `fixture ${key}\n`)
  const approved = hostKeyFingerprintOf(Buffer.from(key.split(' ')[1]!, 'base64'))
  const deadline = new AbortController()
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal)
  const enqueue = sidecars.withSidecarSnapshotQueue
  vi.spyOn(sidecars, 'withSidecarSnapshotQueue').mockImplementation((file, task) =>
    enqueue(file, async () => {
      deadline.abort()
      return task()
    })
  )
  await expect(
    rememberApprovedHostKey({ ...policy, sessionFile }, approved, signal)
  ).rejects.toThrow('timed out')
  expect((await loadTrustedHostKeys()).records.map((record) => record.key)).toEqual([
    competing.toString('base64')
  ])
})

it('keeps an approved login when publishing the durable approval exceeds the deadline', async () => {
  const { sessionFile } = fixture()
  const config = parseSshGOutput('userknownhostsfile none\nglobalknownhostsfile none')
  const signal = new AbortController().signal
  const policy = await pinSystemSshHostKey({ host: 'fixture', port: 22 }, config, 'ssh', signal)
  const key = fresh()
  writeFileSync(sessionFile, `fixture ${key}\n`)
  const approved = hostKeyFingerprintOf(Buffer.from(key.split(' ')[1]!, 'base64'))
  const deadline = new AbortController()
  vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal)
  vi.spyOn(sidecars, 'writeSidecarSnapshot').mockImplementation(
    async (_file, _payload, beforePublish) => {
      deadline.abort()
      await beforePublish?.()
    }
  )
  await rememberApprovedHostKey({ ...policy, sessionFile }, approved, signal)
  expect(deadline.signal.aborted).toBe(true)
  expect((await loadTrustedHostKeys()).records).toEqual([])
})

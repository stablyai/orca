import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as ssh2 from 'ssh2'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { afterEach, expect, it, vi } from 'vitest'
import * as durable from '../../filesystem/durable-file-write'
import * as sidecars from '../../filesystem/sidecar-snapshot-file'
import { parseSshGOutput } from '../config/ssh-g-config-resolution'
import * as sshConfig from '../config/ssh-g-config-resolution'
import { splitOpenSshArguments } from '../config/ssh-config-arguments'
import { buildSshArgsForSocket, refreshSystemSshTrust } from '../system-transport/system-ssh-args'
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

it('keeps the selected client defaults and pins when the original lookup failed', async () => {
  const { original, extra, sessionFile } = fixture()
  const stored = fresh()
  const key = Buffer.from(stored.split(' ')[1]!, 'base64')
  const endpoint = { host: 'fixture', port: 2222 }
  await trustHostKey({ ...endpoint, keyType: 'ecdsa-sha2-nistp256', key })
  const alternate = ssh2.utils.generateKeyPairSync('ecdsa', { bits: 384 }).public
  await trustHostKey({
    ...endpoint,
    keyType: 'ecdsa-sha2-nistp384',
    key: Buffer.from(alternate.split(' ')[1]!, 'base64')
  })
  vi.spyOn(knownHosts, 'defaultKnownHostsFiles').mockReturnValue([])
  vi.spyOn(sshConfig, 'runSshG').mockResolvedValue(parseSshGOutput(`globalknownhostsfile ${extra}`))
  const selected = parseSshGOutput('hostname fixture\nport 2222\nuserknownhostsfile none')
  const policy = await pinSystemSshHostKey(
    endpoint,
    selected,
    'fixture',
    new AbortController().signal,
    {
      ...original,
      resolved: null
    }
  )
  const projected = async () =>
    (await policy.refreshTrust(undefined, sessionFile))!.files
      .map((file) => readFileSync(file, 'utf8'))
      .join('')
  expect(await projected()).toContain(`[fixture]:2222 ${stored.trim()}`)
  // With no original -G, the file might belong to both clients. A change
  // must not silently leave either competing key as the sole grant.
  const changed = fresh()
  writeFileSync(extra, `[fixture]:2222 ${changed}\n`)
  expect((await policy.refreshTrust(undefined, sessionFile))?.changed).toBe(true)
  const conflict = await projected()
  expect(conflict).toContain(`@revoked [fixture]:2222,fixture ${changed.trim()}`)
  expect(conflict).toContain(`[fixture]:2222 ${alternate.trim()}`)
  expect(conflict).not.toContain(stored.trim())
  writeFileSync(extra, `@revoked [fixture]:2222 ${stored}\n`)
  const refreshed = await projected()
  expect(refreshed).toContain(`@revoked [fixture]:2222 ${stored.trim()}`)
  expect(refreshed).not.toMatch(/^\[fixture\]:2222 ecdsa-sha2-nistp256 /m)
  expect(refreshed).toContain(`[fixture]:2222 ${alternate.trim()}`)
})

it('restricts supplemental files to revocations when a picker may hide strict site policy', async () => {
  const { prior, extra, selected, original, sessionFile } = fixture()
  const site = vi.spyOn(sshConfig, 'siteConfigMayRestrictHostKeys').mockResolvedValue(true)
  const supplied = fresh()
  const revoked = fresh()
  const originalKey = fresh()
  writeFileSync(prior, '')
  writeFileSync(extra, `[fixture]:2222 ${supplied}\n@revoked [fixture]:2222 ${revoked}\n`)
  const policy = await pinSystemSshHostKey(
    original,
    selected,
    'fixture-ssh',
    new AbortController().signal,
    { ...original, configFile: 'picker-config' }
  )
  expect(policy.strict).toBe(true)
  // The scope of grants stays fixed even if the site file is edited after admission.
  site.mockResolvedValue(false)
  const read = async () => {
    const current = await policy.refreshTrust(undefined, sessionFile)
    const files = current?.files ?? [extra]
    return files.map((file) => readFileSync(file, 'utf8')).join('')
  }
  const initial = await read()
  expect(initial).toContain(`@revoked [fixture]:2222 ${revoked.trim()}`)
  expect(initial).not.toContain(supplied.trim())
  writeFileSync(prior, `[fixture]:2222 ${originalKey}\n`)
  const next = await read()
  expect(next).toContain(originalKey.trim())
  expect(next).toContain(revoked.trim())
  expect(next).not.toContain(supplied.trim())
})

it('binds an unsupported client to its port and refuses to drop a bare lookup on refresh', async () => {
  const { prior, extra, selected, original, sessionFile } = fixture()
  const endpoint = { host: 'fixture', port: 2222 }
  const key = fresh()
  writeFileSync(prior, `[fixture]:2222 ${key}\n`)
  Object.assign(selected, endpoint, { hostname: 'fixture', user: 'test' })
  const prepare = () =>
    pinSystemSshHostKey(endpoint, selected, 'fixture-ssh', new AbortController().signal, {
      ...original,
      bindImplicitAlias: true
    })
  const policy = await prepare()
  const args = buildSshArgsForSocket(
    { id: 'fixture', label: 'fixture', username: 'test', ...endpoint },
    { hostKeyPolicy: policy, resolvedConfig: selected },
    null
  )
  expect(args).toContain('HostKeyAlias="[fixture]:2222"')
  writeFileSync(extra, `@revoked fixture ${key}\n`)
  await expect(policy.refreshTrust(undefined, sessionFile)).rejects.toThrow('bare host')
  writeFileSync(extra, `fixture ${fresh()}\n`)
  await expect(prepare()).rejects.toThrow('bare host')
})

it('preserves command revocations without letting a provider extend original strict trust', async () => {
  const { prior, selected, original, sessionFile, prepare } = fixture()
  original.resolved.strictHostKeyChecking = 'true'
  const grant = `[fixture]:2222 ${fresh()}`
  const revoked = `@revoked [fixture]:2222 ${fresh()}`
  // Only the local fixture script and synthetic records participate in this test.
  const provider = `${sessionFile} provider.cjs`
  const output = [grant, revoked, ''].join('\n')
  writeFileSync(provider, `process.stdout.write(${JSON.stringify(output)})`)
  const command = `"${process.execPath.replaceAll('\\', '/')}" "${provider.replaceAll('\\', '/')}"`
  Object.assign(
    selected,
    parseSshGOutput(
      `userknownhostsfile none\nglobalknownhostsfile none\nknownhostscommand ${command}`
    )
  )
  for (const initial of ['', `${grant}\n`]) {
    writeFileSync(prior, initial)
    const policy = await prepare()
    const current = await policy.refreshTrust(undefined, sessionFile)
    const args = buildSshArgsForSocket(
      { id: 'fixture', label: 'fixture', host: 'fixture', port: 2222, username: 'test' },
      { hostKeyPolicy: policy, currentKnownHosts: current },
      null
    )
    const setting = args.find((arg) => arg.startsWith('KnownHostsCommand='))
    expect(setting).toBeDefined()
    const [program, ...argv] = splitOpenSshArguments(setting!.slice('KnownHostsCommand='.length))
    expect(program).toBe(process.execPath.replaceAll('\\', '/'))
    expect(argv.at(-1)).toBe(provider.replaceAll('\\', '/'))
    const { stdout } = await promisify(execFile)(process.execPath, argv, { timeout: 5000 })
    expect(stdout.trim()).toBe(revoked.trim())
    const projected = (current?.files ?? policy.globalFiles ?? [])
      .map((path) => readFileSync(path, 'utf8'))
      .join('')
    expect(projected.includes(grant.trim())).toBe(Boolean(initial))
    if (initial) {
      writeFileSync(provider, 'process.exitCode = 17')
      await expect(
        promisify(execFile)(process.execPath, argv, { timeout: 5000 })
      ).rejects.toMatchObject({ code: 1 })
    }
  }
})

it('applies a new strict file decision to the provider on the next independent handshake', async () => {
  const { original, selected, prior, sessionFile, prepare } = fixture()
  const target = { id: 'fixture', label: 'fixture', host: 'fixture', port: 2222, username: 'test' }
  selected.knownHostsCommand = 'fixture-provider %H'
  selected.strictHostKeyChecking = 'no'
  original.resolved.strictHostKeyChecking = 'no'
  const policy = await prepare()
  const args = async () =>
    buildSshArgsForSocket(
      target,
      {
        hostKeyPolicy: policy,
        currentKnownHosts: await policy.refreshTrust(undefined, sessionFile)
      },
      null
    )
  // Keep the provider's authorized first-contact behavior until trust changes.
  expect(await args()).toContain('KnownHostsCommand=fixture-provider %H')
  writeFileSync(prior, `[fixture]:2222 ${fresh()}\n`)
  const updated = await args()
  expect(updated).toContain('StrictHostKeyChecking=yes')
  expect(updated).toContainEqual(expect.stringMatching(/^KnownHostsCommand=.*fixture-provider %H$/))
})

it('preserves an independent provider match when no private entry was needed', async () => {
  const { original, selected, sessionFile, prepare } = fixture()
  for (const config of [original.resolved, selected]) {
    config.userKnownHostsFiles = ['none']
    config.strictHostKeyChecking = 'no'
    config.knownHostsCommand = 'fixture-provider %H'
  }
  const policy = await prepare()
  const signal = new AbortController().signal
  await expect(policy.enrollment!.verifySession(sessionFile, signal)).rejects.toThrow(
    'Host key verification failed'
  )
  const key = hostKeyFingerprintOf(Buffer.from(fresh().split(' ')[1]!, 'base64'))
  await policy.enrollment!.verifySession(sessionFile, signal, key)
  const args = buildSshArgsForSocket(
    { id: 'fixture', label: 'fixture', host: 'fixture', port: 2222, username: 'test' },
    { hostKeyPolicy: policy, currentKnownHosts: await policy.refreshTrust(signal, sessionFile) },
    null
  )
  expect(args).toContain('StrictHostKeyChecking=yes')
  expect(args).toContain('KnownHostsCommand=fixture-provider %H')
  expect((await loadTrustedHostKeys()).records).toHaveLength(0)
})

it('binds the absence of a host key provider across independent handshakes', async () => {
  const { original, selected, prepare, sessionFile } = fixture()
  original.resolved.strictHostKeyChecking = 'yes'
  const policy = await prepare()
  selected.knownHostsCommand = 'later-provider %H'
  const target = { id: 'fixture', label: 'fixture', host: 'fixture', port: 2222, username: 'test' }
  const current = await policy.refreshTrust(undefined, sessionFile)
  for (const currentKnownHosts of [undefined, current, { files: [], changed: true }]) {
    const args = buildSshArgsForSocket(target, { hostKeyPolicy: policy, currentKnownHosts }, null)
    expect(args.filter((arg) => arg.startsWith('KnownHostsCommand='))).toEqual([
      'KnownHostsCommand=none'
    ])
    expect(args).toContain('StrictHostKeyChecking=yes')
  }
  expect(buildSshArgsForSocket(target, {}, null)).not.toContain('KnownHostsCommand=none')
  const legacy = { ...policy, supportsKnownHostsCommand: false }
  const args = buildSshArgsForSocket(target, { hostKeyPolicy: legacy }, null)
  expect(args.some((arg) => arg.startsWith('KnownHostsCommand='))).toBe(false)
  expect(args).toContain('StrictHostKeyChecking=yes')
})

it('treats an explicit KnownHostsCommand opt-out as no provider', () => {
  expect(parseSshGOutput('knownhostscommand none').knownHostsCommand).toBeUndefined()
})

it('checks the private target entry before announcing that an automatic login is reusable', async () => {
  const { original, selected, sessionFile, prepare } = fixture()
  for (const config of [original.resolved, selected]) {
    config.userKnownHostsFiles = ['none']
    config.strictHostKeyChecking = 'no'
  }
  const policy = await prepare()
  const verify = (observed?: string) =>
    policy.enrollment!.verifySession(sessionFile, new AbortController().signal, observed)
  const key = fresh()
  await expect(verify()).rejects.toThrow('Host key verification failed')
  writeFileSync(sessionFile, `other ${key}\n`)
  await expect(verify()).rejects.toThrow('Host key verification failed')
  writeFileSync(sessionFile, `[fixture]:2222 ${key}\n`)
  await verify()
  expect((await policy.refreshTrust(undefined, sessionFile))?.files).toContain(sessionFile)
  expect((await loadTrustedHostKeys()).records).toHaveLength(0)
})

it('drops the first-contact session entry when its stored pin is replaced', async () => {
  const { original, selected, sessionFile, prepare } = fixture()
  for (const config of [original.resolved, selected]) {
    config.userKnownHostsFiles = ['none']
    config.strictHostKeyChecking = 'ask'
  }
  const signal = new AbortController().signal
  const policy = await prepare()
  const first = fresh()
  const replacement = fresh()
  const blob = (line: string) => Buffer.from(line.split(' ')[1]!, 'base64')
  writeFileSync(sessionFile, `[fixture]:2222 ${first}\n`)
  await rememberApprovedHostKey(
    { ...policy, sessionFile },
    hostKeyFingerprintOf(blob(first)),
    signal
  )
  await policy.enrollment!.verifySession(sessionFile, signal)
  expect((await policy.refreshTrust(signal, sessionFile))?.changed).toBe(false)
  await trustHostKey({
    host: 'fixture',
    port: 2222,
    keyType: 'ecdsa-sha2-nistp256',
    key: blob(replacement)
  })
  const next = await policy.refreshTrust(signal, sessionFile)
  expect(next?.changed).toBe(true)
  expect(next?.files).not.toContain(sessionFile)
  const snapshot = next?.files.map((file) => readFileSync(file, 'utf8')).join('')
  expect(snapshot).toContain(`[fixture]:2222 ${replacement.trim()}`)
  expect(snapshot).not.toContain(first.trim())
})

it('accepts independent bare-host evidence only for the key the login verified', async () => {
  const { original, selected, prior, sessionFile, prepare } = fixture()
  selected.strictHostKeyChecking = 'no'
  original.resolved.strictHostKeyChecking = 'no'
  const key = fresh()
  writeFileSync(prior, `fixture ${key}\n`)
  const policy = await prepare()
  const fingerprint = (line: string) =>
    hostKeyFingerprintOf(Buffer.from(line.split(' ')[1]!, 'base64'))
  const verify = (observed: string) =>
    policy.enrollment!.verifySession(sessionFile, new AbortController().signal, observed)
  await expect(verify(fingerprint(fresh()))).rejects.toThrow('Host key verification failed')
  await verify(fingerprint(key))
  expect((await loadTrustedHostKeys()).records).toHaveLength(0)
})

it('keeps supplemental revocation binding even when the original client requires a match', async () => {
  const { prior, extra, original, sessionFile, prepare } = fixture()
  original.resolved.strictHostKeyChecking = 'true'
  const key = fresh()
  writeFileSync(prior, `[fixture]:2222 ${key}\n`)
  const revoked = `@revoked [fixture]:2222 ${key}\n`
  writeFileSync(extra, revoked)
  const policy = await prepare()
  const live = await policy.refreshTrust(undefined, sessionFile)
  expect(live?.files.map((p) => readFileSync(p, 'utf8')).join('')).toContain(revoked)
  await expect(policy.refreshTrust()).rejects.toThrow('Host key verification failed')
})

it('can use an original file alone only when supplemental revocations clearly name another host', async () => {
  const { prior, extra, prepare } = fixture()
  const key = fresh()
  writeFileSync(prior, `[fixture]:2222 ${key}\n`)
  writeFileSync(extra, `@revoked unrelated.invalid ${key}\n`)
  const policy = await prepare()
  expect((await policy.refreshTrust())?.files).toEqual([prior])
  for (const name of ['*', '192.0.2.1', 'fixture', '[fixture]:2222']) {
    writeFileSync(extra, `@revoked ${name} ${key}\n`)
    await expect(policy.refreshTrust()).rejects.toThrow('Host key verification failed')
  }
})

it('binds both clients to the same revision until the next handshake', async () => {
  const { prior, extra, sessionFile, prepare } = fixture()
  const approved = fresh()
  const other = fresh()
  writeFileSync(prior, `[fixture]:2222 ${approved}\n`)
  const policy = await prepare()
  const live = await policy.refreshTrust(undefined, sessionFile)
  writeFileSync(extra, `[fixture]:2222 ${other}\n`)
  writeFileSync(prior, `@revoked [fixture]:2222 ${approved}\n`)
  expect(live?.files).not.toContain(prior)
  expect(live?.files).not.toContain(extra)
  expect(live?.files.map((p) => readFileSync(p, 'utf8')).join('')).toBe(
    `[fixture]:2222 ${approved}\n`
  )
  const next = await policy.refreshTrust(undefined, sessionFile)
  expect(next?.changed).toBe(true)
  expect(next?.files.map((p) => readFileSync(p, 'utf8')).join('')).toContain(
    `@revoked [fixture]:2222 ${approved}`
  )
})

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

it('keeps both original bare keys when only one is repeated under the supplemental port', async () => {
  const { prior, extra, sessionFile, prepare } = fixture()
  const first = fresh()
  const second = fresh()
  const inactive = fresh()
  writeFileSync(prior, `fixture ${first}\nfixture ${second}\n`)
  writeFileSync(extra, `[fixture]:2222 ${first}\nfixture ${inactive}\n`)
  const policy = await prepare()
  const snapshot = async () => {
    const current = await policy.refreshTrust(undefined, sessionFile)
    return current?.files.map((file) => readFileSync(file, 'utf8')).join('') ?? ''
  }
  const initial = await snapshot()
  expect(initial).toContain(`[fixture]:2222 ${first.trim()}`)
  expect(initial).toContain(`[fixture]:2222 ${second.trim()}`)
  expect(initial).not.toContain(`[fixture]:2222 ${inactive.trim()}`)
  writeFileSync(extra, `[fixture]:2222 ${first}\n@revoked fixture ${second}\n`)
  const revoked = await snapshot()
  expect(revoked).toContain(`@revoked fixture ${second.trim()}`)
  expect(revoked).not.toContain(`[fixture]:2222 ${second.trim()}`)
  writeFileSync(prior, `[fixture]:2222 ${first}\nfixture ${second}\n`)
  writeFileSync(extra, `[fixture]:2222 ${first}\n`)
  expect(await snapshot()).not.toContain(`[fixture]:2222 ${second.trim()}`)
})

it('refreshes the login when a supplemental port entry becomes original', async () => {
  const { prior, extra, sessionFile, prepare } = fixture()
  const first = fresh()
  const second = fresh()
  const bare = `fixture ${first}\nfixture ${second}\n`
  const port = `[fixture]:2222 ${first}\n`
  writeFileSync(prior, bare)
  writeFileSync(extra, port)
  const policy = await prepare()
  expect((await policy.refreshTrust(undefined, sessionFile))?.changed).toBe(false)
  // The same lines in the same order now express different precedence.
  writeFileSync(prior, bare + port)
  writeFileSync(extra, '')
  const next = await policy.refreshTrust(undefined, sessionFile)
  expect(next?.changed).toBe(true)
  expect(next?.files.map((file) => readFileSync(file, 'utf8')).join('')).not.toContain(
    `[fixture]:2222 ${second.trim()}`
  )
})

it('ignores an inactive bare key when a port-specific host is known', async () => {
  const { prior, extra, sessionFile, prepare } = fixture()
  const primary = fresh()
  writeFileSync(prior, `[fixture]:2222 ${primary}\n`)
  writeFileSync(extra, `fixture ${fresh()}\n`)
  const policy = await prepare()
  const live = await policy.refreshTrust(undefined, sessionFile)
  expect(live?.changed).toBe(false)
  const effective = live?.files.map((p) => readFileSync(p, 'utf8')).join('')
  expect(effective).toContain(`[fixture]:2222 ${primary}`)
  expect(effective).not.toContain('@revoked')
})

// Public test data. The unmarked certificate is deliberately not a plain-key grant.
const certificate =
  'ssh-ed25519-cert-v01@openssh.com AAAAIHNzaC1lZDI1NTE5LWNlcnQtdjAxQG9wZW5zc2guY29tAAAAIDpZV3gc4vu9peGJ5JPUOzSooHw1ptDAS5gmrDbGEmMtAAAAIPzyN5jHh4tolsbIusoLYABRviH1i9UyL4Tc7RSSUtCXAAAAAAAAAAAAAAACAAAAB2ZpeHR1cmUAAAANAAAACTEyNy4wLjAuMQAAAABrMftuAAAAAGszFdoAAAAAAAAAAAAAAAAAAAAzAAAAC3NzaC1lZDI1NTE5AAAAIDvMSVmRljZBRRzVtc6rrY5gFhaJQx2LuExeTiOJG/zjAAAAUwAAAAtzc2gtZWQyNTUxOQAAAEC0ZOroYRSlJ6Pnqe0/qQOgl1O6YM9+k0U2a93GWWA+2OzxL9y5w75A4E4ilwxxBQ6AC8y5qEiGKGG726R2UfAM'

it('keeps an independent pin despite malformed certificate fields', async () => {
  const { prior, sessionFile, prepare } = fixture()
  const key = fresh()
  await trustHostKey({
    host: 'fixture',
    port: 2222,
    keyType: 'ecdsa-sha2-nistp256',
    key: Buffer.from(key.split(' ')[1]!, 'base64')
  })
  const type = certificate.split(' ')[0]!
  for (const invalid of ['!!!', key.split(' ')[1]!, `${certificate.split(' ')[1]}=`]) {
    writeFileSync(prior, `[fixture]:2222 ${type} ${invalid}\n`)
    const live = await (await prepare()).refreshTrust(undefined, sessionFile)
    const projected = live?.files.map((file) => readFileSync(file, 'utf8')).join('')
    expect(projected).toContain(`[fixture]:2222 ${key.trim()}`)
  }
})

it('leaves an opaque original port record to OpenSSH without promoting bare keys', async () => {
  const { prior, extra, sessionFile, prepare } = fixture()
  const first = fresh()
  const second = fresh()
  const bare = `fixture ${first}\nfixture ${second}\n`
  const port = `[fixture]:2222 ${certificate}\n`
  writeFileSync(prior, bare + port)
  writeFileSync(extra, `[fixture]:2222 ${first}\n`)
  const policy = await prepare()
  const live = await policy.refreshTrust(undefined, sessionFile)
  // The native file is authoritative for this port, including the opaque record.
  expect(live?.files.map((file) => readFileSync(file, 'utf8')).join('')).toBe(bare + port)
  expect(policy.strict).toBe(true)
  writeFileSync(prior, `${bare}[elsewhere]:2222 ${certificate}\n`)
  const next = await policy.refreshTrust(undefined, sessionFile)
  expect(next?.changed).toBe(true)
  expect(next?.files.map((file) => readFileSync(file, 'utf8')).join('')).toContain(
    `[fixture]:2222 ${second.trim()}`
  )
})

it('preserves opaque certificate revocations and retires the old login when they change', async () => {
  const { prior, extra, sessionFile, prepare } = fixture()
  writeFileSync(prior, `[fixture]:2222 ${fresh()}\n`)
  const denied = `@cert-authority [fixture]:2222 ${fresh()}\n`
  writeFileSync(extra, denied)
  const policy = await prepare()
  // A public loopback test certificate. Only the revocation record matters,
  // independent of the validity period or whether ssh-keygen is installed.
  const record = `@revoked [fixture]:2222 ${certificate}`
  writeFileSync(extra, denied + record)
  const now = await policy.refreshTrust(undefined, sessionFile)
  expect(now?.changed).toBe(true)
  const effective = now?.files.map((p) => readFileSync(p, 'utf8')).join('')
  expect(effective).toContain(record)
  expect(effective).not.toContain('@cert-authority')
  writeFileSync(prior, '')
  writeFileSync(extra, record)
  expect((await prepare()).strict).toBe(true)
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

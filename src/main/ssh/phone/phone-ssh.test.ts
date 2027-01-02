import { generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto'
import { afterEach, expect, it, vi } from 'vitest'
import { PhoneSshRun, phoneSshPin, type PhoneSshIdentity } from '#shared/rpc-contract/ssh/phone-ssh'
import { phoneSshAgent } from './phone-ssh-agent'
import { PhoneSshLogins } from './phone-ssh-login'

const host = generateKeyPairSync('ed25519')
const user = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
const algorithm = 'ecdsa-sha2-nistp256'
const bound = 'publickey-hostbound-v00@openssh.com'
const destination = 'deploy@build.invalid'
const phoneId = randomUUID()

function field(value: Buffer | string) {
  const size = Buffer.alloc(4)
  size.writeUInt32BE(value.length)
  return Buffer.concat([size, Buffer.from(value)])
}

const serverKey = Buffer.concat([
  field('ssh-ed25519'),
  field(
    host.publicKey
      .export({
        format: 'der',
        type: 'spki'
      })
      .subarray(-32)
  )
])
const phoneKey = Buffer.concat([
  field(algorithm),
  field('nistp256'),
  field(
    user.publicKey
      .export({
        format: 'der',
        type: 'spki'
      })
      .subarray(-65)
  )
])

const identity: PhoneSshIdentity = {
  destination,
  hostKey: serverKey.toString('base64'),
  publicKey: phoneKey.toString('base64')
}

const request = {
  destination,
  agent: 'builder',
  task: 'Check build',
  phoneId,
  pin: phoneSshPin(phoneId, identity),
  command: 'secret-sentinel'
}

function exchange(session: Buffer, forward = false) {
  return Buffer.concat([
    Buffer.of(27),
    field('session-bind@openssh.com'),
    field(serverKey),
    field(session),
    field(Buffer.concat([field('ssh-ed25519'), field(sign(null, session, host.privateKey))])),
    Buffer.of(forward ? 1 : 0)
  ])
}

function auth(session: Buffer, account = 'deploy', method = bound, key = serverKey) {
  return Buffer.concat([
    field(session),
    Buffer.of(50),
    field(account),
    field('ssh-connection'),
    field(method),
    Buffer.of(1),
    field(algorithm),
    field(phoneKey),
    ...(method === bound ? [field(key)] : [])
  ])
}

function signatureInteger(component: Buffer) {
  const magnitude = component.subarray(component.findIndex((byte) => byte !== 0))
  return field(magnitude.readInt8() < 0 ? Buffer.concat([Buffer.of(0), magnitude]) : magnitude)
}

function signRequest(payload: Buffer) {
  return Buffer.concat([Buffer.of(13), field(phoneKey), field(payload), Buffer.alloc(4)])
}

it('only releases one SSH userauth signature and refuses its reuse on a second exchange', async () => {
  const session = randomBytes(32)
  const payload = auth(session)
  const signature = sign('sha256', payload, { key: user.privateKey, dsaEncoding: 'ieee-p1363' })
  const agent = phoneSshAgent(identity, async (proof) => {
    expect(proof.session).toBe(session.toString('base64'))
    expect(proof.hostbound).toBe(true)
    return signature.toString('base64')
  })
  expect(await agent(exchange(session))).toEqual(Buffer.of(6))
  expect(await agent(Buffer.of(11))).toEqual(
    Buffer.concat([Buffer.of(12, 0, 0, 0, 1), field(phoneKey), field('Orca Mobile')])
  )
  const result = await agent(signRequest(payload))
  expect(result[0]).toBe(14)
  expect(result.subarray(9, 28).toString()).toBe(algorithm)
  const r = signatureInteger(signature.subarray(0, 32))
  const s = signatureInteger(signature.subarray(32))
  const blob = Buffer.concat([field(algorithm), field(Buffer.concat([r, s]))])
  expect(result).toEqual(Buffer.concat([Buffer.of(14), field(blob)]))
  await expect(agent(signRequest(payload))).rejects.toThrow('did not match')
  const other = randomBytes(32)
  const next = phoneSshAgent(identity, async () => signature.toString('base64'))
  await next(exchange(other))
  await next(Buffer.of(11))
  await expect(next(signRequest(auth(other)))).rejects.toThrow('did not match')
})

it('rejects missing, forwarded, forged and repeated server bindings', async () => {
  const session = randomBytes(64)
  const forged = exchange(session)
  forged[forged.length - 2] ^= 1
  for (const packet of [Buffer.of(11), exchange(session, true), forged]) {
    const agent = phoneSshAgent(identity, async () => 'unreachable')
    await expect(agent(packet)).rejects.toThrow('did not match')
  }
  const agent = phoneSshAgent(identity, async () => 'unreachable')
  await agent(exchange(session))
  await expect(agent(exchange(session))).rejects.toThrow('did not match')
})

it('refuses arbitrary signing, changed accounts, hosts, sessions, flags and trailing data before consent', async () => {
  const session = randomBytes(32)
  const flags = signRequest(auth(session))
  flags[flags.length - 1] = 1
  for (const frame of [
    signRequest(Buffer.from('SSHSIG')),
    signRequest(auth(session, 'root')),
    signRequest(auth(session, 'deploy', 'other')),
    signRequest(auth(session, 'deploy', bound, randomBytes(51))),
    signRequest(auth(randomBytes(32))),
    signRequest(Buffer.concat([auth(session), Buffer.of(0)])),
    flags,
    Buffer.concat([signRequest(auth(session)), Buffer.of(1)])
  ]) {
    const agent = phoneSshAgent(identity, async () => {
      throw new Error('unexpected approval')
    })
    await agent(exchange(session))
    await agent(Buffer.of(11))
    await expect(agent(frame)).rejects.toThrow('did not match')
  }
})

it('bounds the command and rejects ssh options, invalid ports and misleading agent labels', () => {
  expect(
    PhoneSshRun.parse({ ...request, command: 'a'.repeat(8192), destination: 'a@b:65535' })
      .destination
  ).toBe('a@b:65535')
  for (const change of [
    { destination: 'a@-F' },
    { destination: 'a@b:65536' },
    { destination: 'a@b\nHost *' },
    { command: 'a'.repeat(8193) },
    { task: 'hello\u202e' }
  ]) {
    expect(PhoneSshRun.safeParse({ ...request, ...change }).success).toBe(false)
  }
})

it('does not open a client when either key was substituted after enrollment', async () => {
  for (const substitution of [{ hostKey: 'a'.repeat(68) }, { publicKey: 'a'.repeat(140) }]) {
    const launch = vi.fn(async () => {
      throw new Error('unexpected launch')
    })
    const logins = new PhoneSshLogins(launch)
    const phone = {
      id: phoneId,
      connection: 'first',
      current: () => true,
      onDisconnect: () => () => {}
    }
    const refused = expect(logins.run(request, new AbortController().signal)).rejects.toThrow(
      'failed or was cancelled'
    )
    const { login } = await logins.control(phone, { action: 'read' })
    await expect(
      logins.control(phone, {
        action: 'prepare',
        id: login!.id,
        identity: { ...identity, ...substitution }
      })
    ).rejects.toThrow('no longer available')
    await refused
    expect(launch).not.toHaveBeenCalled()
  }
})

afterEach(() => vi.useRealTimers())

async function prepared(holdOpen = false) {
  const caller = new AbortController()
  const connection = new AbortController()
  let paired = true
  const phone = {
    id: phoneId,
    connection: 'first',
    current: () => paired,
    onDisconnect: (cancel: () => void) => {
      connection.signal.addEventListener('abort', cancel)
      return () => connection.signal.removeEventListener('abort', cancel)
    }
  }
  const logins = new PhoneSshLogins(async (_identity, _command, signal, approve) => {
    const signature = await approve({ session: 'session', hostSignature: 'proof', hostbound: true })
    signal.throwIfAborted()
    if (holdOpen) {
      await new Promise<void>((resolve) =>
        signal.addEventListener('abort', () => resolve(), { once: true })
      )
      signal.throwIfAborted()
    }
    return {
      exitCode: 0,
      stdoutBase64: Buffer.from(signature).toString('base64'),
      stderrBase64: ''
    }
  })
  const run = logins.run(request, caller.signal)
  const waiting = await logins.control(phone, { action: 'read' })
  expect(JSON.stringify(waiting)).not.toContain('secret-sentinel')
  const id = waiting.login!.id
  const review = await logins.control(phone, { action: 'prepare', id, identity })
  expect(review.login?.phase).toBe('verify')
  return {
    caller,
    connection,
    phone,
    logins,
    run,
    id,
    revoke: () => {
      paired = false
    }
  }
}

it('rejoins a pending preparation on the same connection without cancelling or extending it', async () => {
  vi.useFakeTimers()
  const ready = Promise.withResolvers<void>()
  const phone = {
    id: phoneId,
    connection: 'first',
    current: () => true,
    onDisconnect: () => () => {}
  }
  const logins = new PhoneSshLogins(async (_identity, _command, _signal, approve) => {
    await ready.promise
    await approve({ session: 'session', hostSignature: 'proof', hostbound: true })
    throw new Error('unexpected approval')
  })
  const run = expect(logins.run(request, new AbortController().signal)).rejects.toThrow(
    'failed or was cancelled'
  )
  const waiting = await logins.control(phone, { action: 'read' })
  const prepare = { action: 'prepare', id: waiting.login!.id, identity } as const
  const first = logins.control(phone, prepare)
  await expect(logins.control({ ...phone, connection: 'other' }, prepare)).rejects.toThrow(
    'no longer available'
  )
  vi.advanceTimersByTime(23_000)
  const reopened = logins.control(phone, prepare)
  ready.resolve()
  const results = await Promise.all([first, reopened])
  expect(results[0].login).toMatchObject({ phase: 'verify', remainingMs: 67_000 })
  expect(results[1]).toEqual(results[0])
  vi.advanceTimersByTime(67_000)
  await run
})

it('scopes consent to the paired phone, original connection and still-pending request', async () => {
  const { phone, logins, run, id } = await prepared()
  const approve = { action: 'approve', id, signature: 'proof' } as const
  const other = { ...phone, id: randomUUID() }
  expect((await logins.control(other, { action: 'read' })).login).toBeNull()
  await expect(logins.control(other, approve)).rejects.toThrow('no longer available')
  await expect(logins.control({ ...phone, connection: 'another' }, approve)).rejects.toThrow(
    'no longer available'
  )
  await expect(logins.control(phone, { ...approve, id: randomUUID() })).rejects.toThrow(
    'no longer available'
  )
  expect((await logins.control(phone, approve)).login?.phase).toBe('approved')
  await expect(logins.control(phone, approve)).rejects.toThrow('no longer available')
  expect((await run).exitCode).toBe(0)
})

it.each(['end', 'limit'])(
  'ends only the managed connection on %s after signing',
  async (reason) => {
    vi.useFakeTimers()
    const { phone, logins, run, id } = await prepared(true)
    const rejected = expect(run).rejects.toThrow('failed or was cancelled')
    await logins.control(phone, { action: 'approve', id, signature: 'signed' })
    vi.advanceTimersByTime(299_999)
    expect((await logins.control(phone, { action: 'read' })).login?.phase).toBe('approved')
    if (reason === 'limit') {
      vi.advanceTimersByTime(1)
    } else {
      await logins.control(phone, { action: 'stop', id })
    }
    await rejected
    expect((await logins.control(phone, { action: 'read' })).login).toBeNull()
  }
)

it.each(['deny', 'caller', 'phone', 'revoked', 'deadline'])(
  'fails closed on %s during approval',
  async (failure) => {
    vi.useFakeTimers()
    const { phone, logins, run, id, caller, connection, revoke } = await prepared()
    const rejected = expect(run).rejects.toThrow('failed or was cancelled')
    if (failure === 'deny') {
      await logins.control(phone, { action: 'stop', id })
    } else if (failure === 'caller') {
      caller.abort()
    } else if (failure === 'phone') {
      connection.abort()
    } else if (failure === 'deadline') {
      vi.advanceTimersByTime(90_000)
    } else {
      revoke()
      await expect(
        logins.control(phone, { action: 'approve', id, signature: 'late' })
      ).rejects.toThrow('no longer available')
    }
    await expect(
      logins.control(phone, { action: 'approve', id, signature: 'old' })
    ).rejects.toThrow('no longer available')
    await rejected
  }
)

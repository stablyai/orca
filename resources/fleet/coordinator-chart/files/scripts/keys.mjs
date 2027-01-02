// Init container `keys`: the coordinator's pairing identity and SSH key.
// Each lives in its own Kubernetes Secret. A Secret with every key is used as it is; an empty
// one is filled once, here, with freshly generated keys (written back to that Secret only, with an
// optimistic update so two starts can never write two identities); a Secret with only some keys
// stops the start. The keys are then written to in-memory volumes that the Orca container mounts
// read-only. Values are never printed.
// Witness: the home volume records the fingerprints it was served with (IDENTITY_WITNESS). An empty
// Secret on a home that has a witness, or a Secret with other keys, is a refusal, never a new
// identity: an emptied or recreated Secret would otherwise silently unpair every client and host.
// Deliberate rotation = delete the witness file. IDENTITY_WITNESS=off skips it (no home);
// unset is an error.
import { execFileSync } from 'node:child_process'
import { createHash, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { presence, readSecret, writeSecret } from './kube-secret.mjs'
import { guardCoordinatorTerm } from './term-guard.mjs'

const NAME = process.env.ORCA_COORDINATOR_NAME ?? 'orca-coordinator'
const IDENTITY_DIR = process.env.IDENTITY_DIR ?? '/run/orca-identity'
const SSH_DIR = process.env.SSH_DIR ?? '/run/orca-ssh'
const IDENTITY_KEYS = ['orca-e2ee-keypair.json', 'host-installation.json', 'agent-session-authority.key']
const SSH_KEYS = ['id_ed25519', 'id_ed25519.pub']
// Fail closed: the base sets the home path; only a variant without a home (v2) says `off`.
const WITNESS = process.env.IDENTITY_WITNESS ?? ''
if (!WITNESS) { throw new Error('IDENTITY_WITNESS must be a file on the home volume, or off') }

function sha256(...parts) {
  const hash = createHash('sha256')
  for (const part of parts) { hash.update(part).update('\0') }
  return hash.digest('hex')
}

/** Public parts only: what clients and forges know this coordinator by. */
const FINGERPRINT = {
  identity: (data) => sha256(JSON.parse(data['orca-e2ee-keypair.json'].toString('utf8')).publicKeyB64, data['host-installation.json']),
  ssh: (data) => sha256(data['id_ed25519.pub'].toString('utf8').trim().split(' ').slice(0, 2).join(' '))
}

function readWitness() {
  if (WITNESS === 'off' || !existsSync(WITNESS)) { return {} }
  return JSON.parse(readFileSync(WITNESS, 'utf8'))
}

function writeWitness(witness) {
  if (WITNESS === 'off') { return }
  writeFileSync(`${WITNESS}.next`, JSON.stringify(witness), { mode: 0o600 })
  renameSync(`${WITNESS}.next`, WITNESS)
}

function b64(buffer) {
  return Buffer.from(buffer).toString('base64')
}

/** Orca's formats: a tweetnacl box keypair (X25519), an installation id, a 32-byte HMAC key. */
function newIdentity() {
  const { privateKey, publicKey } = generateKeyPairSync('x25519')
  const secret = Buffer.from(privateKey.export({ format: 'jwk' }).d, 'base64url')
  const pub = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url')
  return {
    'orca-e2ee-keypair.json': JSON.stringify({ v: 1, publicKeyB64: b64(pub), secretKeyB64: b64(secret) }),
    'host-installation.json': JSON.stringify({ installationId: randomUUID() }),
    'agent-session-authority.key': randomBytes(32)
  }
}

function checkIdentity(data) {
  const pair = JSON.parse(data['orca-e2ee-keypair.json'].toString('utf8'))
  const ok =
    pair.v === 1 &&
    Buffer.from(pair.publicKeyB64 ?? '', 'base64').length === 32 &&
    Buffer.from(pair.secretKeyB64 ?? '', 'base64').length === 32 &&
    typeof JSON.parse(data['host-installation.json'].toString('utf8')).installationId === 'string' &&
    data['agent-session-authority.key'].length === 32
  if (!ok) { throw new Error(`Secret ${NAME}-identity holds a malformed identity; refusing to start`) }
}

function newSshKey() {
  const dir = mkdtempSync(join(tmpdir(), 'orca-ssh-'))
  try {
    execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', NAME, '-f', join(dir, 'k')], {
      stdio: ['ignore', 'ignore', 'inherit']
    })
    return { id_ed25519: readFileSync(join(dir, 'k')), 'id_ed25519.pub': readFileSync(join(dir, 'k.pub')) }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function checkSshKey(data) {
  const dir = mkdtempSync(join(tmpdir(), 'orca-ssh-'))
  try {
    writeFileSync(join(dir, 'k'), data.id_ed25519, { mode: 0o600 })
    const derived = execFileSync('ssh-keygen', ['-y', '-f', join(dir, 'k')]).toString().trim().split(' ').slice(0, 2)
    const stored = data['id_ed25519.pub'].toString().trim().split(' ').slice(0, 2)
    if (derived.join(' ') !== stored.join(' ')) {
      throw new Error(`Secret ${NAME}-ssh: the public key does not belong to the private key`)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

async function ensure(kind, secretName, keys, generate, check, witness) {
  const read = await readSecret(secretName)
  const state = presence(read.data, keys)
  if (state === 'some') {
    throw new Error(`Secret ${secretName} has only some of ${keys.join(', ')}; fix it by hand`)
  }
  if (state === 'all') {
    check(read.data)
    if (witness[kind] && witness[kind] !== FINGERPRINT[kind](read.data)) {
      throw new Error(`Secret ${secretName} holds other keys than this home was served with; restore the Secret, or delete ${WITNESS} for a deliberate rotation`)
    }
    console.log(`keys: ${secretName}: using the stored keys`)
    return read.data
  }
  if (witness[kind]) {
    throw new Error(`Secret ${secretName} is empty but this home was served with keys; restore the Secret from its backup instead of minting new ones`)
  }
  const fresh = generate()
  await writeSecret(secretName, read, { ...read.data, ...fresh })
  console.log(`keys: ${secretName}: generated and stored new keys`)
  const stored = await readSecret(secretName)
  check(stored.data)
  return stored.data
}

function materialize(dir, keys, data) {
  for (const key of keys) {
    // A rerun in the same pod finds the earlier read-only copy.
    rmSync(join(dir, key), { force: true })
    writeFileSync(join(dir, key), data[key], { mode: 0o400 })
  }
}

await guardCoordinatorTerm()
const witness = readWitness()
const identity = await ensure('identity', `${NAME}-identity`, IDENTITY_KEYS, newIdentity, checkIdentity, witness)
const ssh = await ensure('ssh', `${NAME}-ssh`, SSH_KEYS, newSshKey, checkSshKey, witness)
writeWitness({ identity: FINGERPRINT.identity(identity), ssh: FINGERPRINT.ssh(ssh) })
materialize(IDENTITY_DIR, IDENTITY_KEYS, identity)
materialize(SSH_DIR, SSH_KEYS, ssh)
const fingerprint = execFileSync('ssh-keygen', ['-l', '-f', join(SSH_DIR, 'id_ed25519.pub')]).toString().trim()
console.log(`keys: SSH public key ${fingerprint}`)

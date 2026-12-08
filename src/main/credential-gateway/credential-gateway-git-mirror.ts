import { runProcess, spawnProcess } from '@orca/process-host'
import { mkdir, mkdtemp, rename, rm, stat } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { dirname, join } from 'node:path'
import { createGunzip } from 'node:zlib'
import { refuse } from './credential-gateway-access'
import { emitGatewayPush } from './credential-gateway-push-events'
import { basicAuthorization, type ForgeCredential } from './credential-gateway-git-credentials'
import { credentialGatewayEnv } from './credential-gateway-env'
import { hooked, hookMirror } from './credential-gateway-git-mirror-hook'

/** Mirrors never grow past this; a push beyond it is refused with that reason. */
const MIRROR_CAP_MB = Number(credentialGatewayEnv('ORCA_CREDENTIAL_GATEWAY_GIT_MAX_MB') ?? 4096)

export type MirrorPush = {
  forge: string
  repo: string
  phase: 'refs' | 'rpc'
  /** The launch's grant: its git namespace in the mirror, so it sees only its own refs. */
  namespace: string
  branch: string
  /** The task the launch works for: the only one that may push a branch it made. */
  owner: string
  /** The Dispatch named in the push event; null for a launch started without one. */
  dispatchId: string | null
  /** The repository's protected branches, fetched as the push's base so it stays thin. */
  baseBranches: readonly string[]
  /** Whether a grant still has a live launch; namespaces of ended ones are pruned. */
  grantLive: (grantId: string) => boolean
}

export type MirrorGit = typeof git

/** git with the forge's login in its env (never its arguments), no prompts, no user config. */
function git(
  args: string[],
  options: {
    credential?: ForgeCredential
    env?: Record<string, string>
    config?: [string, string][]
    input?: NodeJS.ReadableStream
  } = {}
): Promise<{ code: number; stdout: Buffer; stderr: string }> {
  const config: [string, string][] = [...(options.config ?? [])]
  if (options.credential) {
    config.push(['http.extraHeader', `Authorization: ${basicAuthorization(options.credential)}`])
  }
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? '/usr/bin:/bin',
    HOME: process.env.HOME ?? '/',
    GIT_TERMINAL_PROMPT: '0',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_COUNT: String(config.length),
    ...options.env
  }
  config.forEach(([key, value], index) => {
    env[`GIT_CONFIG_KEY_${index}`] = key
    env[`GIT_CONFIG_VALUE_${index}`] = value
  })
  return new Promise((resolve) => {
    const child = spawnProcess({ program: 'git', args, env, stdio: 'pipe' })
    const out: Buffer[] = []
    let err = ''
    child.stdout.on('data', (chunk: Buffer) => out.push(chunk))
    child.stderr.on('data', (chunk: Buffer) => {
      err += chunk.toString('utf8')
    })
    child.on('error', () => resolve({ code: -1, stdout: Buffer.alloc(0), stderr: '' }))
    child.stdin.on('error', () => undefined)
    child.on('close', (code) =>
      resolve({ code: code ?? -1, stdout: Buffer.concat(out), stderr: err })
    )
    if (options.input) {
      options.input.pipe(child.stdin)
    } else {
      child.stdin.end()
    }
  })
}

/** The coordinator's bare copy of one repository, made whole in a temporary place and moved into
 *  position, so no push ever meets it without its hook and settings. A mirror made before the rename
 *  to credential gateway, or moved with its folder, is hooked again in place first. */
export function ensureMirror(root: string, forge: string, repo: string): Promise<string> {
  const mirror = join(root, forge.toLowerCase(), `${repo.toLowerCase()}.git`)
  // One at a time per mirror: a second push waits for the first one's hooking instead of redoing it.
  const run = (mirrorsInPreparation.get(mirror) ?? Promise.resolve()).then(() =>
    prepareMirror(mirror)
  )
  const settled = run.then(
    () => undefined,
    () => undefined
  )
  mirrorsInPreparation.set(mirror, settled)
  void settled.then(() => {
    if (mirrorsInPreparation.get(mirror) === settled) {
      mirrorsInPreparation.delete(mirror)
    }
  })
  return run
}

const mirrorsInPreparation = new Map<string, Promise<void>>()

async function prepareMirror(mirror: string): Promise<string> {
  if (await hooked(mirror, git)) {
    return mirror
  }
  const existing = await stat(join(mirror, 'HEAD')).then(
    () => true,
    () => false
  )
  if (existing) {
    await hookMirror(mirror, mirror, git)
    return mirror
  }
  await mkdir(dirname(mirror), { recursive: true, mode: 0o700 })
  const staging = await mkdtemp(`${mirror}.init-`)
  await git(['init', '--bare', '--quiet', staging])
  await hookMirror(staging, mirror, git)
  await rename(staging, mirror).catch(() => rm(staging, { recursive: true, force: true }))
  return mirror
}

function pktLine(text: string): string {
  return `${(text.length + 4).toString(16).padStart(4, '0')}${text}`
}

/** Only this launch's namespace is visible to it: no other worker's branch names or commits. */
function onlyOwnRefs(namespace: string): [string, string][] {
  return [
    ['receive.hideRefs', '^refs/namespaces/'],
    ['receive.hideRefs', `!^refs/namespaces/${namespace}/`]
  ]
}

const SIZE_CHECK_MS = 60_000
/** No single push brings more than this, whatever room is left. */
const PUSH_CAP_BYTES = 1024 * 1024 * 1024
const measured = new Map<string, { at: number; usedKb: number }>()

/** Bytes a push may still bring: the cap minus what the mirrors use, measured at most once a minute
 *  and again after every accepted push. Zero when it cannot be measured (fail closed). */
async function roomForPush(root: string): Promise<number> {
  let entry = measured.get(root)
  if (!entry || Date.now() - entry.at >= SIZE_CHECK_MS) {
    const result = await runProcess({
      program: 'du',
      args: ['-sk', root],
      timeoutMs: 30_000
    }).catch(() => null)
    const usedKb = Number(result?.stdout.split(/\s/)[0])
    if (result?.code !== 0 || result.timedOut || !Number.isFinite(usedKb)) {
      return 0
    }
    entry = { at: Date.now(), usedKb }
    measured.set(root, entry)
  }
  return Math.min(PUSH_CAP_BYTES, Math.max(0, (MIRROR_CAP_MB * 1024 - entry.usedKb) * 1024))
}

/** Drops the namespaces of grants with no live launch, then lets git pack what is left. */
async function prune(mirror: string, grantLive: (grantId: string) => boolean): Promise<void> {
  const refs = await git(['-C', mirror, 'for-each-ref', '--format=%(refname)', 'refs/namespaces/'])
  for (const ref of refs.stdout.toString('utf8').split('\n').filter(Boolean)) {
    const namespace = ref.split('/')[2]
    if (namespace && !grantLive(namespace)) {
      await git(['-C', mirror, 'update-ref', '-d', ref])
    }
  }
  await git(['-C', mirror, 'gc', '--auto', '--quiet'])
}

/** The branch and its base as the forge has them now, inside the launch's namespace; whether the
 *  forge already has the branch. */
async function syncFromForge(
  mirror: string,
  push: MirrorPush,
  credential: ForgeCredential
): Promise<{ branchOnForge: boolean }> {
  const forgeUrl = `https://${push.forge}/${push.repo}.git`
  const own = `refs/namespaces/${push.namespace}/refs/heads/`
  let branchOnForge = false
  // One branch at a time: a branch the forge does not have yet must not fail the others.
  for (const branch of [push.branch, ...push.baseBranches]) {
    const spec = `+refs/heads/${branch}:${own}${branch}`
    const fetched = await git(['-C', mirror, 'fetch', '--quiet', '--no-tags', forgeUrl, spec], {
      credential
    })
    branchOnForge ||= branch === push.branch && fetched.code === 0
  }
  return { branchOnForge }
}

/** The forge's own default branch, which no worker pushes to whatever the coordinator's checkout says. */
async function forgeDefaultBranch(
  push: MirrorPush,
  credential: ForgeCredential
): Promise<string | null> {
  const forgeUrl = `https://${push.forge}/${push.repo}.git`
  const answer = await git(['ls-remote', '--symref', forgeUrl, 'HEAD'], { credential })
  if (answer.code !== 0) {
    return null
  }
  return /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(answer.stdout.toString('utf8'))?.[1] ?? null
}

// Which task made each branch through this mirror: a branch the forge already has is pushed only by
// the task that made it, so a host cannot claim somebody else's branch by naming it.
function ownerKey(branch: string): string {
  return `gateway-owner.${branch}.task`
}

async function branchOwner(mirror: string, branch: string): Promise<string | null> {
  // Owners recorded before the rename to credential gateway are read under their old key.
  for (const key of [ownerKey(branch), `relay-owner.${branch}.task`]) {
    const answer = await git(['-C', mirror, 'config', '--get', key])
    if (answer.code === 0) {
      return answer.stdout.toString('utf8').trim()
    }
  }
  return null
}

/** Refuses a push to the forge's default branch, or to a branch the forge has that another task made. */
async function mayPushBranch(
  mirror: string,
  push: MirrorPush,
  credential: ForgeCredential,
  branchOnForge: boolean
): Promise<string | null> {
  const defaultBranch = await forgeDefaultBranch(push, credential)
  if (!defaultBranch) {
    return `The credential gateway could not read the default branch of ${push.repo}; nothing is pushed.`
  }
  if (defaultBranch === push.branch) {
    return `${push.branch} is the default branch of ${push.repo}.`
  }
  if (branchOnForge && (await branchOwner(mirror, push.branch)) !== push.owner) {
    return `${push.branch} already exists on the forge and was not made through this coordinator for this task.`
  }
  return null
}

/** A push: checked in the coordinator's mirror, then sent to the forge without force. */
export async function pushThroughMirror(
  push: MirrorPush,
  req: IncomingMessage,
  res: ServerResponse,
  credential: ForgeCredential,
  mirrorRoot: string
): Promise<void> {
  const mirror = await ensureMirror(mirrorRoot, push.forge, push.repo)
  const env = { GIT_NAMESPACE: push.namespace }
  const config = onlyOwnRefs(push.namespace)
  if (push.phase === 'refs') {
    const { branchOnForge } = await syncFromForge(mirror, push, credential)
    const refusal = await mayPushBranch(mirror, push, credential, branchOnForge)
    if (refusal) {
      refuse(res, 403, refusal)
      return
    }
    const advert = await git(['receive-pack', '--stateless-rpc', '--advertise-refs', mirror], {
      env,
      config
    })
    if (advert.code !== 0) {
      refuse(res, 502, 'The credential gateway could not prepare the push.')
      return
    }
    res.writeHead(200, {
      'content-type': 'application/x-git-receive-pack-advertisement',
      'cache-control': 'no-cache'
    })
    res.end(
      Buffer.concat([Buffer.from(`${pktLine('# service=git-receive-pack\n')}0000`), advert.stdout])
    )
    return
  }
  const room = await roomForPush(mirrorRoot)
  if (room <= 0) {
    refuse(res, 507, 'The coordinator has no room for this push now.')
    return
  }
  // The refs phase ran in another request: the same checks again before anything is received.
  const { branchOnForge } = await syncFromForge(mirror, { ...push, baseBranches: [] }, credential)
  const refusal = await mayPushBranch(mirror, push, credential, branchOnForge)
  if (refusal) {
    refuse(res, 403, refusal)
    return
  }
  const ref = `refs/heads/${push.branch}`
  const body = req.headers['content-encoding'] === 'gzip' ? req.pipe(createGunzip()) : req
  const received = await git(['receive-pack', '--stateless-rpc', mirror], {
    env: { ...env, ORCA_CREDENTIAL_GATEWAY_ALLOWED_REF: ref },
    // A pack past the room left is refused by git itself, compressed or not.
    config: [...config, ['receive.maxInputSize', String(room)]],
    input: body
  })
  measured.delete(mirrorRoot)
  if (received.code === 0 && received.stdout.includes(Buffer.from(`ok ${ref}`))) {
    const own = `refs/namespaces/${push.namespace}/${ref}`
    const forgeUrl = `https://${push.forge}/${push.repo}.git`
    const pushed = await git(
      ['-C', mirror, 'push', '--quiet', '--no-verify', forgeUrl, `${own}:${ref}`],
      {
        credential
      }
    )
    if (pushed.code !== 0) {
      // Back to what the forge has, so a retry starts from the truth; the forge says why.
      await syncFromForge(mirror, { ...push, baseBranches: [] }, credential)
      const reason = pushed.stderr.split('\n').find((line) => /rejected|error|denied/i.test(line))
      refuse(res, 502, `The forge did not take the push: ${reason?.trim() ?? 'unknown reason'}`)
      return
    }
    if (!branchOnForge) {
      await git(['-C', mirror, 'config', ownerKey(push.branch), push.owner])
    }
    const head = await git(['-C', mirror, 'rev-parse', '--verify', own])
    emitGatewayPush({
      forge: push.forge,
      repo: push.repo,
      branch: push.branch,
      head: head.stdout.toString('utf8').trim(),
      dispatchId: push.dispatchId
    })
  }
  res.writeHead(200, {
    'content-type': 'application/x-git-receive-pack-result',
    'cache-control': 'no-cache'
  })
  res.end(received.stdout)
  void prune(mirror, push.grantLive).catch(() => undefined)
}

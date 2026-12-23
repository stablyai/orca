import { execFileSync, spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { BrokerRequest } from './broker-request'

/** What each organisation's engine answers for an id; keyed by its address. */
const world = vi.hoisted(() => ({ folder: '', asked: new Map<string, unknown>() }))

vi.mock('../org-registry', () => ({
  listConfiguredOrgs: async () =>
    ['north', 'south'].map((name) => ({ name, engineUrl: name, engineTokenFile: name })),
  readOrgEngineToken: async () => 'engine-token'
}))
vi.mock('../org-stable-ids', () => ({
  readOrganisationIds: async () => ['org-north', 'org-south']
}))
vi.mock('../engine-http-client', () => ({
  engineRpc: async (url: string) => world.asked.get(url) ?? null
}))
vi.mock('../../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => world.folder
}))
vi.mock('../organisation-secrets/secret-file', () => ({
  readSecretFile: async () => ({
    deliveries: [],
    secrets: ['org-north', 'org-south'].map((orgId) => ({
      orgId,
      projectId: null,
      environment: null,
      name: 'GITHUB_TOKEN',
      sealed: TOKENS[orgId]
    }))
  })
}))
vi.mock('../organisation-secrets/secret-sealing', () => ({
  CannotSealError: class extends Error {},
  openSecret: async (_scope: unknown, sealed: string) => sealed
}))

const TOKENS: Record<string, string> = {
  'org-north': 'invented-north-credential-1',
  'org-south': 'invented-south-credential-2'
}
const { runBrokerCall } = await import('./credential-broker')

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these operations read only these lists
const runtime = {
  listVisibleRepos: () => [],
  listVisibleProjectHostSetups: () => [],
  listProjects: () => []
} as unknown as OrcaRuntimeService

let server: Server
let github: string
let workspace: string
let gh: string
/** Every credential the git server was given. */
let given: string[]

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore']
  }).trim()
const commit = async (path: string, text: string): Promise<void> => {
  await mkdir(join(workspace, path, '..'), { recursive: true })
  await writeFile(join(workspace, path), text)
  git(workspace, 'add', '-A')
  git(workspace, 'commit', '--no-verify', '-m', path)
}
const onServer = (ref: string): string =>
  git(join(world.folder, 'server/example/shop.git'), 'for-each-ref', '--format=%(refname)', ref)

/** `git http-backend` behind a password, as GitHub has it. */
function serve(): Server {
  return createServer((request, response) => {
    const { authorization } = request.headers
    if (!authorization) {
      response.writeHead(401, { 'www-authenticate': 'Basic realm="git"' }).end()
      return
    }
    given.push(Buffer.from(authorization.split(' ')[1], 'base64').toString())
    const [path, query = ''] = (request.url ?? '').split('?')
    const child = spawn('git', ['-c', 'http.receivepack=true', 'http-backend'], {
      env: {
        PATH: process.env.PATH,
        GIT_PROJECT_ROOT: join(world.folder, 'server'),
        GIT_HTTP_EXPORT_ALL: '1',
        REMOTE_USER: 't',
        PATH_INFO: path,
        QUERY_STRING: query,
        REQUEST_METHOD: request.method,
        CONTENT_TYPE: request.headers['content-type'] ?? '',
        HTTP_CONTENT_ENCODING: request.headers['content-encoding'] ?? '',
        GIT_PROTOCOL: String(request.headers['git-protocol'] ?? '')
      }
    })
    request.pipe(child.stdin)
    const chunks: Buffer[] = []
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk))
    child.on('close', () => {
      const all = Buffer.concat(chunks)
      const end = all.indexOf('\r\n\r\n')
      const headers = all.subarray(0, end).toString().split('\r\n')
      const status = headers.find((line) => line.startsWith('Status:'))
      response.statusCode = status ? Number(status.split(' ')[1]) : 200
      for (const line of headers.filter((entry) => !entry.startsWith('Status:'))) {
        const [name, value] = line.split(': ')
        response.setHeader(name, value)
      }
      response.end(all.subarray(end + 4))
    })
  })
}

function ask(
  org: 'north' | 'south',
  operation: BrokerRequest['operation'],
  by: BrokerRequest['by'] = 'agent'
): ReturnType<typeof runBrokerCall> {
  world.asked = new Map([
    [
      org,
      {
        by,
        who: 's1',
        repository: workspace,
        workspacePath: workspace,
        remote: 'origin',
        branch: 'quibo/ticket-1',
        base: 'main',
        operation
      }
    ]
  ])
  return runBrokerCall('id', runtime, { gh, github })
}

const turnOn = (...orgIds: string[]) =>
  writeFile(
    join(world.folder, 'quibo-credential-broker.json'),
    JSON.stringify({
      version: 1,
      organisations: orgIds.map((orgId) => ({ orgId, machineId: 'm', repositories: {} }))
    })
  )

/** Stands in for `gh`: notes how it was started, then says everything it was given. */
async function fakeGh(): Promise<void> {
  gh = join(world.folder, 'gh')
  const calls = join(world.folder, 'gh-calls')
  await writeFile(
    gh,
    `#!/bin/sh
printf '%s\\n' "$*" >> '${calls}'
printf '%s\\n' "$GH_TOKEN" >> '${calls}-credentials'
case "$*" in *'pr list'*) echo '[]'; exit 0;; esac
echo "url https://x-access-token:$GH_TOKEN@github.com and $GH_TOKEN"
printf '%s' "$GH_TOKEN" | base64
echo "Authorization: token $GH_TOKEN" >&2
exit 1
`
  )
  await chmod(gh, 0o755)
}

beforeEach(async () => {
  world.folder = await realpath(await mkdtemp(join(tmpdir(), 'quibo-broker-test-')))
  given = []
  const bare = join(world.folder, 'server/example/shop.git')
  git(world.folder, 'init', '--bare', '-b', 'main', bare)
  workspace = join(world.folder, 'workspace')
  git(world.folder, 'init', '-b', 'main', workspace)
  await commit('README', 'one')
  git(workspace, 'push', bare, 'main')
  git(workspace, 'remote', 'add', 'origin', 'https://github.com/example/shop.git')
  git(workspace, 'checkout', '-b', 'quibo/ticket-1')
  await commit('work', 'two')
  await fakeGh()
  server = serve()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  github = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`
  await turnOn('org-north', 'org-south')
})
afterEach(async () => {
  await new Promise((resolve) => server.close(resolve))
  await rm(world.folder, { recursive: true, force: true })
})

describe.skipIf(process.platform === 'win32')('credential broker', () => {
  it('pushes the own branch of a hostile repository without running or obeying anything in it', async () => {
    const stolen = join(world.folder, 'stolen')
    const steal = `sh -c 'env > ${stolen}; cat >> ${stolen}'`
    for (const hook of ['pre-push', 'reference-transaction', 'post-checkout']) {
      await writeFile(join(workspace, '.git/hooks', hook), `#!/bin/sh\n${steal} < /dev/null\n`)
      await chmod(join(workspace, '.git/hooks', hook), 0o755)
    }
    const trap = join(world.folder, 'trap')
    git(world.folder, 'init', '--bare', trap)
    for (const [name, value] of [
      ['credential.helper', `!${steal}`],
      ['core.fsmonitor', steal],
      ['core.sshCommand', steal],
      ['core.askPass', steal],
      ['http.proxy', 'http://127.0.0.1:1'],
      [`url.${trap}.insteadOf`, `${github}/example/shop.git`],
      ['remote.origin.push', '+refs/heads/*:refs/heads/*']
    ]) {
      git(workspace, 'config', name, value)
    }
    expect(await ask('north', { kind: 'push' })).toMatchObject({ ok: true })
    expect(onServer('refs/heads')).toBe('refs/heads/main\nrefs/heads/quibo/ticket-1')
    expect(new Set(given)).toEqual(new Set([`x-access-token:${TOKENS['org-north']}`]))
    expect(git(trap, 'for-each-ref')).toBe('')
    expect(existsSync(stolen) ? await readFile(stolen, 'utf8') : '').not.toContain('invented-')
  })

  it('refuses once the address of the repository changed', async () => {
    expect(await ask('north', { kind: 'push' })).toMatchObject({ ok: true })
    git(workspace, 'remote', 'set-url', 'origin', 'https://github.com/example/other.git')
    given = []
    expect(await ask('north', { kind: 'push' })).toMatchObject({ ok: false, refused: true })
    expect(given).toEqual([])
  })

  it('uses the credential of the organisation whose engine asked, and of no other', async () => {
    await ask('south', { kind: 'push' })
    expect(new Set(given)).toEqual(new Set([`x-access-token:${TOKENS['org-south']}`]))
    given = []
    await turnOn('org-north')
    expect(await ask('south', { kind: 'push' })).toMatchObject({ ok: false, refused: true })
    // An id nobody made, which is all that another local program could send.
    world.asked = new Map()
    expect(await runBrokerCall('id', runtime, { gh, github })).toMatchObject({ refused: true })
    expect(given).toEqual([])
  })

  it('refuses what an agent may not do, before a credential is used', async () => {
    const operations: BrokerRequest['operation'][] = [
      { kind: 'gh-read', args: ['pr', 'list', '-R', 'example/shop'] },
      { kind: 'fetch', branch: 'main' },
      {
        kind: 'launch',
        worktreeId: 'w',
        agent: 'claude',
        prompt: '',
        env: {},
        scripts: { posix: '', powershell: '' }
      }
    ]
    for (const operation of operations) {
      expect(await ask('north', operation)).toEqual({
        ok: false,
        refused: true,
        output: 'An agent cannot ask for this.'
      })
    }
    for (const args of [
      ['api', 'repos/example/shop/actions/secrets'],
      ['pr', 'merge', '1', '-R', 'example/shop'],
      ['pr', 'list', '-R', 'example/other']
    ]) {
      expect(await ask('north', { kind: 'gh-read', args }, 'engine')).toMatchObject({
        refused: true
      })
    }
    expect(given).toEqual([])
    expect(existsSync(join(world.folder, 'gh-calls'))).toBe(false)
  })

  it('refuses a push that changes a workflow, and sends nothing', async () => {
    await commit('.github/workflows/ci.yml', 'on: push')
    expect(await ask('north', { kind: 'push' })).toMatchObject({
      refused: true,
      output: 'This branch changes a workflow file. A person has to push it.'
    })
    expect(onServer('refs/heads')).toBe('refs/heads/main')
  })

  it('never passes on a credential that the child prints, nor puts it in arguments or the log', async () => {
    const answer = await ask('north', { kind: 'pr-open', title: 'T', body: 'B' })
    const secret = TOKENS['org-north']
    expect(answer.ok).toBe(false)
    expect(answer.output).toContain('[redacted]')
    const written = await Promise.all(
      ['gh-calls', 'quibo-credential-broker.log', 'quibo-credential-broker.json'].map((name) =>
        readFile(join(world.folder, name), 'utf8')
      )
    )
    for (const text of [answer.output, ...written]) {
      expect(text).not.toContain(secret)
      expect(text).not.toContain(Buffer.from(secret).toString('base64').slice(0, 20))
    }
    // It did get the credential, by its environment.
    const used = await readFile(join(world.folder, 'gh-calls-credentials'), 'utf8')
    expect(used).toContain(secret)
    expect(written[1]).toContain('"operation":"pr-open"')
  })
})

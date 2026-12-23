import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PROJECT_HOST_SETUP_HOST_TARGET_RUNTIME_CAPABILITY } from '../../shared/remote-runtime/protocol/worktree-runtime-capabilities'
import { ProjectHostSetupUpdate } from '../../shared/rpc-contract/projects/project-runtime-params'
import { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { wslHostWindowsDriveRefusalMessage } from '../../shared/remote-runtime/wsl-hosts/wsl-host-windows-drive-refusal'
import { PROJECT_HANDLERS } from './project'
import { REPO_HANDLERS } from './repo'

const CWD = join(tmpdir(), 'orca-project-cli-cwd')
const REFUSAL = 'requires --path to be an absolute path on the remote server'
const SETUP_METHODS = {
  'project setup-existing-folder': 'projectHostSetup.setupExistingFolder',
  'project setup-create': 'projectHostSetup.create',
  'project setup-update': 'projectHostSetup.update'
} as const
type SetupCommand = keyof typeof SETUP_METHODS
const COMMANDS: SetupCommand[] = [
  'project setup-existing-folder',
  'project setup-create',
  'project setup-update'
]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function createClient({
  setupHostId = 'local',
  environment
}: { setupHostId?: string; environment?: string } = {}): RuntimeClient {
  const client = new RuntimeClient('/mock/orca', undefined, null, environment ?? null)
  vi.spyOn(client, 'call').mockImplementation(async (method) => ({
    id: 'req-1',
    ok: true,
    _meta: { runtimeId: 'mock-host' },
    result:
      method === 'ssh.listTargetSummaries'
        ? { targets: [{ id: 't1', label: 'box' }] }
        : method === 'project.list'
          ? { projects: [{ id: 'p1', displayName: 'P1' }] }
          : method === 'status.get'
            ? { capabilities: [PROJECT_HOST_SETUP_HOST_TARGET_RUNTIME_CAPABILITY] }
            : method === 'projectHostSetup.list'
              ? { setups: [{ id: 's1', hostId: setupHostId }] }
              : {}
  }))
  return client
}

function runSetup(
  command: SetupCommand,
  client: RuntimeClient,
  host: string | undefined,
  path: string
) {
  const flags = new Map<string, string | boolean>([
    ['path', path],
    command === 'project setup-update' ? ['setup', 's1'] : ['project', 'p1']
  ])
  if (host !== undefined) {
    flags.set('host', host)
  }
  return PROJECT_HANDLERS[command]!({ flags, client, cwd: CWD, json: true })
}

function sentPath(command: SetupCommand, client: RuntimeClient): unknown {
  const call = vi
    .mocked(client.call)
    .mock.calls.find(([method]) => method === SETUP_METHODS[command])
  const params = call?.[1]
  const fields = command === 'project setup-update' && isRecord(params) ? params.updates : params
  return isRecord(fields) ? fields.path : undefined
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe('project setup --path', () => {
  it.each(COMMANDS)('%s refuses a relative path for an SSH host', async (command) => {
    const client = createClient()

    await expect(runSetup(command, client, 'ssh:t1', './repo')).rejects.toThrow(REFUSAL)
    expect(sentPath(command, client)).toBeUndefined()

    await runSetup(command, client, 'ssh:t1', '/srv/repo')
    expect(sentPath(command, client)).toBe('/srv/repo')
  })

  it.each(COMMANDS)(
    '%s resolves a relative local-host path against the caller cwd',
    async (command) => {
      const client = createClient()

      await runSetup(command, client, 'local', './repo')

      expect(sentPath(command, client)).toBe(resolve(CWD, 'repo'))
    }
  )

  it('project setup-update without --host uses the setup host to place --path', async () => {
    const sshClient = createClient({ setupHostId: 'ssh:t1' })
    await expect(runSetup('project setup-update', sshClient, undefined, './repo')).rejects.toThrow(
      REFUSAL
    )
    expect(sentPath('project setup-update', sshClient)).toBeUndefined()

    const localClient = createClient()
    await runSetup('project setup-update', localClient, undefined, './repo')
    expect(sentPath('project setup-update', localClient)).toBe(resolve(CWD, 'repo'))
  })

  it.each(COMMANDS)('%s refuses a relative path through a paired runtime', async (command) => {
    const client = createClient({ environment: 'env-1' })

    await expect(runSetup(command, client, 'local', './repo')).rejects.toThrow(REFUSAL)
    expect(sentPath(command, client)).toBeUndefined()
  })
})

describe('project setup-update clearing flags', () => {
  it('preserves empty --worktree-base-path and --git-username through CLI and RPC', async () => {
    const client = createClient()
    const flags = new Map<string, string | boolean>([
      ['setup', 's1'],
      ['worktree-base-path', ''],
      ['git-username', '']
    ])

    await PROJECT_HANDLERS['project setup-update']!({ flags, client, cwd: CWD, json: true })

    const call = vi
      .mocked(client.call)
      .mock.calls.find(([method]) => method === 'projectHostSetup.update')
    expect(call).toBeDefined()
    const parsed = ProjectHostSetupUpdate.parse(call?.[1])
    expect(parsed.updates.worktreeBasePath).toBe('')
    expect(parsed.updates.gitUsername).toBe('')
  })
})

describe('project setup-update empty --path', () => {
  it('refuses an empty --path instead of reporting an update that leaves the setup path unchanged', async () => {
    const client = createClient()
    const flags = new Map<string, string | boolean>([
      ['setup', 's1'],
      ['path', '']
    ])

    await expect(
      PROJECT_HANDLERS['project setup-update']!({ flags, client, cwd: CWD, json: true })
    ).rejects.toThrow('Missing value for --path')
    expect(
      vi.mocked(client.call).mock.calls.some(([method]) => method === 'projectHostSetup.update')
    ).toBe(false)
  })
})

describe('project setup-update --kind git on a WSL host Windows-drive folder', () => {
  it('asks the host for the Git upgrade and surfaces its refusal', async () => {
    const client = createClient()
    const refusal = wslHostWindowsDriveRefusalMessage('C:\\src\\app')
    vi.mocked(client.call).mockImplementation(async (method) => {
      if (method === 'projectHostSetup.update') {
        throw new RuntimeClientError('runtime_error', refusal)
      }
      return { id: 'req-1', ok: true, _meta: { runtimeId: 'mock-host' }, result: {} }
    })
    const flags = new Map<string, string | boolean>([
      ['setup', 's1'],
      ['kind', 'git']
    ])

    await expect(
      PROJECT_HANDLERS['project setup-update']!({ flags, client, cwd: CWD, json: true })
    ).rejects.toThrow(refusal)
    const call = vi
      .mocked(client.call)
      .mock.calls.find(([method]) => method === 'projectHostSetup.update')
    expect(ProjectHostSetupUpdate.parse(call?.[1]).updates.kind).toBe('git')
  })
})

describe('project setup-existing-folder --kind folder for a repo-keyed project', () => {
  it('forwards a re-run for the folder the project already holds, but refuses a new folder', async () => {
    const docs = resolve(CWD, 'docs')
    const placeholder = resolve(CWD, 'placeholder')
    const setup = { projectId: 'repo:docs', hostId: 'local', setupState: 'ready' }
    const client = new RuntimeClient('/mock/orca', undefined, null, null)
    vi.spyOn(client, 'call').mockImplementation(async (method) => ({
      id: 'req-1',
      ok: true,
      _meta: { runtimeId: 'mock-host' },
      result:
        method === 'projectHostSetup.list'
          ? {
              setups: [
                { ...setup, repoId: 'docs', path: docs },
                { ...setup, repoId: '', path: placeholder }
              ]
            }
          : method === 'project.list'
            ? { projects: [] }
            : {}
    }))
    const run = (path: string, host = 'local') =>
      PROJECT_HANDLERS['project setup-existing-folder']!({
        flags: new Map([
          ['path', path],
          ['kind', 'folder'],
          ['host', host],
          ['project', 'repo:docs']
        ]),
        client,
        cwd: CWD,
        json: true
      })

    await run(docs)
    expect(sentPath('project setup-existing-folder', client)).toBe(docs)
    // A paired server lists its own setups as local.
    vi.mocked(client.call).mockClear()
    await run(docs, 'runtime:env-1')
    expect(sentPath('project setup-existing-folder', client)).toBe(docs)
    vi.mocked(client.call).mockClear()
    // `setup-create --state ready` stores a setup with no folder behind it.
    for (const path of [resolve(CWD, 'other'), placeholder]) {
      await expect(run(path)).rejects.toThrow('no folder set up at that path on this host')
    }
    expect(sentPath('project setup-existing-folder', client)).toBeUndefined()
  })
})

describe('empty --kind', () => {
  it('repo add rejects an empty --kind before calling the runtime', async () => {
    const client = createClient()
    const flags = new Map<string, string | boolean>([
      ['path', '/srv/repo'],
      ['kind', '']
    ])

    await expect(
      REPO_HANDLERS['repo add']!({ flags, client, cwd: CWD, json: true })
    ).rejects.toThrow('--kind must be git or folder')
    expect(client.call).not.toHaveBeenCalled()
  })

  it.each(COMMANDS)('%s rejects an empty --kind before calling the runtime', async (command) => {
    const client = createClient()
    const flags = new Map<string, string | boolean>([
      ['path', '/srv/repo'],
      ['host', 'box'],
      ['kind', ''],
      command === 'project setup-update' ? ['setup', 's1'] : ['project', 'p1']
    ])

    await expect(
      PROJECT_HANDLERS[command]!({ flags, client, cwd: CWD, json: true })
    ).rejects.toThrow('--kind must be git or folder')
    expect(client.call).not.toHaveBeenCalled()
  })
})

describe('repo set --upstream', () => {
  it('links and unlinks a GitHub project through repo.update', async () => {
    const client = createClient()
    vi.mocked(client.call).mockImplementation(async (method) => ({
      id: 'req-1',
      ok: true,
      _meta: { runtimeId: 'mock-host' },
      result: method === 'repo.update' ? { repo: { id: 'r1' } } : {}
    }))
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await REPO_HANDLERS['repo set']!({
      flags: new Map<string, string | boolean>([
        ['repo', 'id:r1'],
        ['upstream', 'Acme/Widgets']
      ]),
      client,
      cwd: CWD,
      json: true
    })
    await REPO_HANDLERS['repo set']!({
      flags: new Map<string, string | boolean>([
        ['repo', 'id:r1'],
        ['upstream', 'none']
      ]),
      client,
      cwd: CWD,
      json: true
    })

    expect(vi.mocked(client.call).mock.calls).toEqual([
      ['repo.update', { repo: 'id:r1', updates: { upstream: { owner: 'Acme', repo: 'Widgets' } } }],
      ['repo.update', { repo: 'id:r1', updates: { upstream: null } }]
    ])
  })

  it('refuses a malformed --upstream before calling the runtime', async () => {
    const client = createClient()
    await expect(
      REPO_HANDLERS['repo set']!({
        flags: new Map<string, string | boolean>([
          ['repo', 'id:r1'],
          ['upstream', 'acme']
        ]),
        client,
        cwd: CWD,
        json: true
      })
    ).rejects.toThrow('--upstream must be <owner>/<repo> or none')
    expect(client.call).not.toHaveBeenCalled()
  })
})

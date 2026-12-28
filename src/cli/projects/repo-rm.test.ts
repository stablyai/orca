import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RepoWithHost } from '#shared/rpc-contract/github/github-repo-target-params'
import { findCommandSpec, parseArgs, validateCommandAndFlags } from '../arguments/args'
import { buildAgentContext } from '../discovery/agent-context'
import { specPaths } from '../discovery/command-spec'
import { suggestCommands } from '../discovery/command-suggestion'
import { formatCommandHelp, formatGroupHelp } from '../discovery/help'
import { formatRootHelp } from '../discovery/root-help'
import { ROOT_HELP_TEXT_SECONDARY } from '../discovery/root-help-text-secondary'
import { dispatch } from '../dispatch/dispatch'
import { HANDLER_GROUPS } from '../dispatch/handler-group-manifest'
import { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { COMMAND_SPECS } from '../specs'

const COMMAND_PATHS = COMMAND_SPECS.flatMap((spec) => specPaths(spec))

function clearCallerEnv(): void {
  for (const key of [
    'ORCA_TERMINAL_HANDLE',
    'ORCA_PANE_KEY',
    'ORCA_AGENT_PANE',
    'ORCA_AGENT_SESSION_ID',
    'ORCA_ENVIRONMENT',
    'ORCA_PAIRING_CODE',
    'ORCA_REMOTE_PAIRING',
    'ORCA_RUNTIME_SOURCE_ID',
    'ORCA_RUNTIME_SOURCE_INCARNATION',
    'ORCA_RUNTIME_SOURCE_PROFILE_PATH'
  ]) {
    vi.stubEnv(key, '')
  }
}

function createClient(
  overrides: {
    remoteEnvironment?: string | null
    responder?: (method: string, params: unknown) => unknown
  } = {}
) {
  const client = new RuntimeClient(
    '/mock/orca',
    undefined,
    null,
    overrides.remoteEnvironment ?? null
  )
  const call = vi.spyOn(client, 'call').mockImplementation(async (method, params) => {
    const result = overrides.responder ? overrides.responder(method, params) : { removed: true }
    return {
      id: 'req-1',
      ok: true,
      _meta: { runtimeId: 'mock-host' },
      result
    }
  })
  return { client, call }
}

beforeEach(() => {
  clearCallerEnv()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

describe('orca repo rm', () => {
  it('parses, validates, and dispatches repo rm in text and json modes', async () => {
    let stdout = ''
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
      stdout = String(line)
    })

    const textRun = createClient()
    const textParsed = parseArgs(
      ['repo', 'rm', '--repo', 'path:/srv/wt/project'],
      COMMAND_PATHS,
      COMMAND_SPECS
    )
    validateCommandAndFlags(COMMAND_SPECS, textParsed)
    await dispatch(textParsed.commandPath, {
      flags: textParsed.flags,
      client: textRun.client,
      cwd: '/tmp',
      json: textParsed.flags.has('json')
    })

    const textCall = textRun.call.mock.calls.find(([method]) => method === 'repo.rm')
    expect(textCall).toBeDefined()
    expect(RepoWithHost.parse(textCall?.[1])).toEqual({ repo: 'path:/srv/wt/project' })
    expect(stdout).toBe('Removed path:/srv/wt/project from Orca.')

    const jsonRun = createClient()
    const jsonParsed = parseArgs(
      ['repo', 'rm', '--repo', 'id:repo-1', '--json'],
      COMMAND_PATHS,
      COMMAND_SPECS
    )
    validateCommandAndFlags(COMMAND_SPECS, jsonParsed)
    await dispatch(jsonParsed.commandPath, {
      flags: jsonParsed.flags,
      client: jsonRun.client,
      cwd: '/tmp',
      json: jsonParsed.flags.has('json')
    })

    const jsonCall = jsonRun.call.mock.calls.find(([method]) => method === 'repo.rm')
    expect(jsonCall).toBeDefined()
    expect(RepoWithHost.parse(jsonCall?.[1])).toEqual({ repo: 'id:repo-1' })
    expect(JSON.parse(stdout)).toEqual({
      id: 'req-1',
      ok: true,
      result: { removed: true },
      _meta: { runtimeId: 'mock-host' }
    })
  })

  it('refuses missing or empty --repo before calling the runtime', async () => {
    for (const flags of [new Map<string, string | boolean>(), new Map([['repo', '']])]) {
      const { client, call } = createClient()
      await expect(
        dispatch(['repo', 'rm'], { flags, client, cwd: '/tmp', json: true })
      ).rejects.toThrow('Missing required --repo')
      expect(call).not.toHaveBeenCalled()
    }
  })

  it('wires repo rm into discovery, help text, agent-context, manifest, and destructive typo guards', async () => {
    const spec = findCommandSpec(COMMAND_SPECS, ['repo', 'rm'])
    expect(spec).toBeDefined()
    expect(spec?.destructive).toBe(true)
    expect(suggestCommands(COMMAND_SPECS, ['repo', 'mv'])).not.toContain('repo rm')

    expect(formatGroupHelp(COMMAND_SPECS, ['repo'])).toContain(
      '  rm                 Remove a repo from Orca without deleting its files'
    )
    const commandHelp = formatCommandHelp(spec!)
    expect(commandHelp).toContain('Usage: orca repo rm --repo <selector> [--json]')
    expect(commandHelp).toContain('stay on disk')

    const primaryLines = formatRootHelp(COMMAND_SPECS).split('\n')
    const rmSummaryLine =
      '  repo rm                   Remove a repo from Orca without deleting its files'
    const showLine = primaryLines.find((line) => line.startsWith('  repo show '))
    expect(primaryLines).toContain(rmSummaryLine)
    expect(rmSummaryLine.indexOf('Remove')).toBe(showLine?.indexOf('Show'))
    expect(ROOT_HELP_TEXT_SECONDARY.split('\n')).toContain(
      '  orca repo rm --repo <selector> [--json]'
    )

    const contextEntry = buildAgentContext(COMMAND_SPECS).commands.find(
      (entry) => entry.command === 'repo rm'
    )
    expect(contextEntry?.flags).toEqual(
      expect.arrayContaining(['repo', 'json', 'environment', 'pairing-code', 'help'])
    )

    const repoGroup = HANDLER_GROUPS.find((group) => group.name === 'repo')
    expect(repoGroup?.keys).toContain('repo rm')
    expect(Object.keys(await repoGroup!.load())).toContain('repo rm')
  })

  it('refuses before calling repo.rm when invoked from a terminal or agent session in the target repo', async () => {
    const runRefusalCase = async (
      env: Record<string, string>,
      responder: (method: string, params: unknown) => unknown,
      expectedCode: string
    ) => {
      clearCallerEnv()
      for (const [key, value] of Object.entries(env)) {
        vi.stubEnv(key, value)
      }
      const { client, call } = createClient({ responder })
      await expect(
        dispatch(['repo', 'rm'], {
          flags: new Map<string, string | boolean>([['repo', 'id:repo-1']]),
          client,
          cwd: '/tmp',
          json: true
        })
      ).rejects.toMatchObject({ code: expectedCode })
      expect(call.mock.calls.some(([method]) => method === 'repo.rm')).toBe(false)
    }

    await runRefusalCase(
      { ORCA_TERMINAL_HANDLE: 'term-self' },
      (method) => {
        if (method === 'terminal.show') {
          return { terminal: { worktreeId: 'repo-1::/srv/repo', executionHostId: 'local' } }
        }
        if (method === 'repo.show') {
          return { repo: { id: 'repo-1', path: '/srv/repo', connectionId: null } }
        }
        throw new Error(`unexpected ${method}`)
      },
      'caller_terminal_in_target_repo'
    )

    await runRefusalCase(
      { ORCA_TERMINAL_HANDLE: 'stale-handle', ORCA_PANE_KEY: 'pane-self' },
      (method) => {
        if (method === 'terminal.show') {
          throw new RuntimeClientError('terminal_handle_stale', 'Stale handle')
        }
        if (method === 'terminal.resolvePane') {
          return {
            terminal: {
              handle: 'term-fresh',
              worktreeId: 'repo-1::/srv/repo',
              executionHostId: 'local',
              connected: true
            }
          }
        }
        if (method === 'repo.show') {
          return { repo: { id: 'repo-1', path: '/srv/repo', connectionId: null } }
        }
        throw new Error(`unexpected ${method}`)
      },
      'caller_terminal_in_target_repo'
    )

    await runRefusalCase(
      { ORCA_AGENT_SESSION_ID: 'sess-self' },
      (method) => {
        if (method === 'orchestration.partyLocation') {
          return { location: { kind: 'chat', worktreeId: 'repo-1::/srv/repo' } }
        }
        if (method === 'repo.show') {
          return { repo: { id: 'repo-1', path: '/srv/repo', connectionId: null } }
        }
        throw new Error(`unexpected ${method}`)
      },
      'caller_session_in_target_repo'
    )

    await runRefusalCase(
      { ORCA_TERMINAL_HANDLE: 'term-runtime-self' },
      (method) => {
        if (method === 'terminal.show') {
          return {
            terminal: { worktreeId: 'repo-1::/srv/repo', executionHostId: 'runtime:env-1' }
          }
        }
        if (method === 'repo.show') {
          return {
            repo: {
              id: 'repo-1',
              path: '/srv/repo',
              connectionId: null,
              executionHostId: 'runtime:env-1'
            }
          }
        }
        throw new Error(`unexpected ${method}`)
      },
      'caller_terminal_in_target_repo'
    )

    await runRefusalCase(
      { ORCA_TERMINAL_HANDLE: 'term-local-runtime-repo' },
      (method, params) => {
        if (method === 'terminal.show') {
          return { terminal: { worktreeId: 'repo-1::/srv/repo', executionHostId: 'local' } }
        }
        if (method === 'repo.show') {
          if (RepoWithHost.parse(params).repoHostId === 'local') {
            throw new RuntimeClientError('repo_not_found', 'repo_not_found')
          }
          return {
            repo: {
              id: 'repo-1',
              path: '/srv/repo',
              connectionId: null,
              executionHostId: 'runtime:env-1'
            }
          }
        }
        throw new Error(`unexpected ${method}`)
      },
      'caller_terminal_in_target_repo'
    )

    await runRefusalCase(
      { ORCA_TERMINAL_HANDLE: 'term-local-runtime-repo-legacy-show' },
      (method) => {
        if (method === 'terminal.show') {
          return { terminal: { worktreeId: 'repo-1::/srv/repo', executionHostId: 'local' } }
        }
        if (method === 'repo.show') {
          // Simulates an older runtime ignoring repoHostId and returning the runtime row again.
          return {
            repo: {
              id: 'repo-1',
              path: '/srv/repo',
              connectionId: null,
              executionHostId: 'runtime:env-1'
            }
          }
        }
        throw new Error(`unexpected ${method}`)
      },
      'caller_terminal_in_target_repo'
    )

    await runRefusalCase(
      { ORCA_AGENT_SESSION_ID: 'sess-local-runtime-repo' },
      (method, params) => {
        if (method === 'orchestration.partyLocation') {
          return { location: { kind: 'chat', worktreeId: 'repo-1::/srv/repo' } }
        }
        if (method === 'repo.show') {
          if (RepoWithHost.parse(params).repoHostId === 'local') {
            throw new RuntimeClientError('repo_not_found', 'repo_not_found')
          }
          return {
            repo: {
              id: 'repo-1',
              path: '/srv/repo',
              connectionId: null,
              executionHostId: 'runtime:env-1'
            }
          }
        }
        throw new Error(`unexpected ${method}`)
      },
      'caller_session_in_target_repo'
    )

    await runRefusalCase(
      { ORCA_TERMINAL_HANDLE: 'term-nested-ssh-self' },
      (method, params) => {
        if (method === 'terminal.show') {
          return { terminal: { worktreeId: 'repo-1::/srv/repo', executionHostId: 'ssh:box' } }
        }
        if (method === 'repo.show') {
          if (RepoWithHost.parse(params).repoHostId === 'ssh:box') {
            throw new RuntimeClientError('repo_not_found', 'repo_not_found')
          }
          return {
            repo: {
              id: 'repo-1',
              path: '/srv/repo',
              connectionId: 'box',
              executionHostId: 'runtime:env-1'
            }
          }
        }
        throw new Error(`unexpected ${method}`)
      },
      'caller_terminal_in_target_repo'
    )
  })

  it('forwards the exact resolved repo id and host from repo.show to repo.rm to avoid selector TOCTOU', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.stubEnv('ORCA_TERMINAL_HANDLE', 'term-other-repo')

    const { client, call } = createClient({
      responder: (method, params) => {
        if (method === 'terminal.show') {
          return { terminal: { worktreeId: 'repo-2::/srv/other', executionHostId: 'local' } }
        }
        if (method === 'repo.show') {
          expect(params).toEqual({ repo: 'path:/srv/repo' })
          return {
            repo: {
              id: 'repo-1',
              path: '/srv/repo',
              connectionId: 'box',
              executionHostId: 'ssh:box'
            }
          }
        }
        if (method === 'repo.rm') {
          return { removed: true }
        }
        throw new Error(`unexpected ${method}`)
      }
    })

    await dispatch(['repo', 'rm'], {
      flags: new Map<string, string | boolean>([['repo', 'path:/srv/repo']]),
      client,
      cwd: '/tmp',
      json: true
    })

    const rmCall = call.mock.calls.find(([method]) => method === 'repo.rm')
    expect(rmCall).toBeDefined()
    expect(RepoWithHost.parse(rmCall?.[1])).toEqual({
      repo: 'id:repo-1',
      repoHostId: 'ssh:box'
    })
  })

  it('allows removing a runtime row when a surviving sibling protects the caller fence', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const cases: {
      env: Record<string, string>
      selector: string
      targetRepo: {
        id: string
        path: string
        connectionId: string | null
        executionHostId: string
      }
      siblingRepo: {
        id: string
        path: string
        connectionId: string | null
        executionHostId: string
      }
      callerLocation:
        | {
            method: 'terminal.show'
            result: { terminal: { worktreeId: string; executionHostId: string } }
          }
        | {
            method: 'orchestration.partyLocation'
            result: { location: { kind: 'chat'; worktreeId: string } }
          }
      expectedSiblingHostId: string
    }[] = [
      {
        env: { ORCA_TERMINAL_HANDLE: 'term-local-protected' },
        selector: 'name:remote-copy',
        targetRepo: {
          id: 'repo-1',
          path: '/srv/repo',
          connectionId: null,
          executionHostId: 'runtime:env-1'
        },
        siblingRepo: {
          id: 'repo-1',
          path: '/srv/repo',
          connectionId: null,
          executionHostId: 'local'
        },
        callerLocation: {
          method: 'terminal.show',
          result: { terminal: { worktreeId: 'repo-1::/srv/repo', executionHostId: 'local' } }
        },
        expectedSiblingHostId: 'local'
      },
      {
        env: { ORCA_AGENT_SESSION_ID: 'sess-local-protected' },
        selector: 'name:remote-copy',
        targetRepo: {
          id: 'repo-1',
          path: '/srv/repo',
          connectionId: null,
          executionHostId: 'runtime:env-1'
        },
        siblingRepo: {
          id: 'repo-1',
          path: '/srv/repo',
          connectionId: null,
          executionHostId: 'local'
        },
        callerLocation: {
          method: 'orchestration.partyLocation',
          result: { location: { kind: 'chat', worktreeId: 'repo-1::/srv/repo' } }
        },
        expectedSiblingHostId: 'local'
      },
      {
        env: { ORCA_TERMINAL_HANDLE: 'term-nested-ssh-protected' },
        selector: 'name:remote-ssh-copy',
        targetRepo: {
          id: 'repo-1',
          path: '/srv/repo',
          connectionId: 'box',
          executionHostId: 'runtime:env-1'
        },
        siblingRepo: {
          id: 'repo-1',
          path: '/srv/repo',
          connectionId: 'box',
          executionHostId: 'ssh:box'
        },
        callerLocation: {
          method: 'terminal.show',
          result: { terminal: { worktreeId: 'repo-1::/srv/repo', executionHostId: 'ssh:box' } }
        },
        expectedSiblingHostId: 'ssh:box'
      }
    ]

    for (const testCase of cases) {
      clearCallerEnv()
      for (const [key, value] of Object.entries(testCase.env)) {
        vi.stubEnv(key, value)
      }
      const { client, call } = createClient({
        responder: (method, params) => {
          if (method === testCase.callerLocation.method) {
            return testCase.callerLocation.result
          }
          if (method === 'repo.show') {
            const parsed = RepoWithHost.parse(params)
            if (parsed.repoHostId === testCase.expectedSiblingHostId) {
              expect(parsed.repo).toBe('id:repo-1')
              return { repo: testCase.siblingRepo }
            }
            expect(parsed).toEqual({ repo: testCase.selector })
            return { repo: testCase.targetRepo }
          }
          if (method === 'repo.rm') {
            return { removed: true }
          }
          throw new Error(`unexpected ${method}`)
        }
      })

      await dispatch(['repo', 'rm'], {
        flags: new Map<string, string | boolean>([['repo', testCase.selector]]),
        client,
        cwd: '/tmp',
        json: true
      })

      const rmCall = call.mock.calls.find(([method]) => method === 'repo.rm')
      expect(rmCall).toBeDefined()
      expect(RepoWithHost.parse(rmCall?.[1])).toEqual({
        repo: 'id:repo-1',
        repoHostId: 'runtime:env-1'
      })
    }
  })

  it('allows repo.rm for callers outside the target repo, in standalone folders, on other hosts, or via remote CLI', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const cases: {
      env: Record<string, string>
      remoteEnvironment?: string
      selector?: string
      responder: (method: string) => unknown
      expectRepoShow: boolean
      expectedRmParams: { repo: string; repoHostId?: string }
    }[] = [
      {
        env: { ORCA_TERMINAL_HANDLE: 'term-other-repo' },
        selector: 'name:repo',
        responder: (method) => {
          if (method === 'terminal.show') {
            return { terminal: { worktreeId: 'repo-2::/srv/other', executionHostId: 'local' } }
          }
          if (method === 'repo.show') {
            return { repo: { id: 'repo-1', path: '/srv/repo', connectionId: null } }
          }
          return { removed: true }
        },
        expectRepoShow: true,
        expectedRmParams: { repo: 'id:repo-1', repoHostId: 'local' }
      },
      {
        env: { ORCA_TERMINAL_HANDLE: 'term-folder' },
        responder: (method) => {
          if (method === 'terminal.show') {
            return { terminal: { worktreeId: 'folder:f1', executionHostId: 'local' } }
          }
          if (method === 'repo.show') {
            throw new Error('repo.show should not be called for standalone folder workspaces')
          }
          return { removed: true }
        },
        expectRepoShow: false,
        expectedRmParams: { repo: 'id:repo-1' }
      },
      {
        env: { ORCA_TERMINAL_HANDLE: 'term-ssh-host' },
        responder: (method) => {
          if (method === 'terminal.show') {
            return { terminal: { worktreeId: 'repo-1::/srv/repo', executionHostId: 'ssh:other' } }
          }
          if (method === 'repo.show') {
            return { repo: { id: 'repo-1', path: '/srv/repo', connectionId: null } }
          }
          return { removed: true }
        },
        expectRepoShow: true,
        expectedRmParams: { repo: 'id:repo-1', repoHostId: 'local' }
      },
      {
        env: { ORCA_TERMINAL_HANDLE: 'term-local-caller-vs-nested-ssh' },
        responder: (method) => {
          if (method === 'terminal.show') {
            return { terminal: { worktreeId: 'repo-1::/srv/repo', executionHostId: 'local' } }
          }
          if (method === 'repo.show') {
            return {
              repo: {
                id: 'repo-1',
                path: '/srv/repo',
                connectionId: 'box',
                executionHostId: 'runtime:env-1'
              }
            }
          }
          return { removed: true }
        },
        expectRepoShow: true,
        expectedRmParams: { repo: 'id:repo-1', repoHostId: 'runtime:env-1' }
      },
      {
        env: { ORCA_TERMINAL_HANDLE: 'term-other-runtime' },
        responder: (method) => {
          if (method === 'terminal.show') {
            return {
              terminal: { worktreeId: 'repo-1::/srv/repo', executionHostId: 'runtime:env-2' }
            }
          }
          if (method === 'repo.show') {
            return {
              repo: {
                id: 'repo-1',
                path: '/srv/repo',
                connectionId: null,
                executionHostId: 'runtime:env-1'
              }
            }
          }
          return { removed: true }
        },
        expectRepoShow: true,
        expectedRmParams: { repo: 'id:repo-1', repoHostId: 'runtime:env-1' }
      },
      {
        env: { ORCA_TERMINAL_HANDLE: 'term-local' },
        remoteEnvironment: 'env-1',
        responder: (method) => {
          if (method === 'terminal.show' || method === 'repo.show') {
            throw new Error(`${method} should not be called for remote CLI invocations`)
          }
          return { removed: true }
        },
        expectRepoShow: false,
        expectedRmParams: { repo: 'id:repo-1' }
      }
    ]

    for (const testCase of cases) {
      clearCallerEnv()
      for (const [key, value] of Object.entries(testCase.env)) {
        vi.stubEnv(key, value)
      }
      const { client, call } = createClient({
        remoteEnvironment: testCase.remoteEnvironment,
        responder: testCase.responder
      })
      await dispatch(['repo', 'rm'], {
        flags: new Map<string, string | boolean>([['repo', testCase.selector ?? 'id:repo-1']]),
        client,
        cwd: '/tmp',
        json: true
      })
      const rmCall = call.mock.calls.find(([method]) => method === 'repo.rm')
      expect(rmCall).toBeDefined()
      expect(RepoWithHost.parse(rmCall?.[1])).toEqual(testCase.expectedRmParams)
      expect(call.mock.calls.some(([method]) => method === 'repo.show')).toBe(
        testCase.expectRepoShow
      )
    }
  })
})

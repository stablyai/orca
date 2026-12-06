import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseArgs, validateCommandAndFlags } from '../arguments/args'
import { RuntimeClient } from '../runtime/client'
import { COMMAND_SPECS } from '../specs'
import { unknownCommandData } from '../discovery/command-suggestion'
import { formatAgentContextSummary } from '../discovery/agent-context'
import { linearConnectCommand } from '../linear/linear-not-connected-recovery'
import { rpcFailureFromResponse } from '../runtime/connection/client-error-recovery'
import { runtimeRestartingError } from '../runtime/connection/runtime-restarting-error'
import { RuntimeClientError, type RuntimeRpcFailureError } from '../runtime/connection/types'
import { createPairingRedactor } from '../runtime/serve/startup/serve-pairing-redaction'
import { PAIR_HANDLERS } from '../server/pair'
import { ENVIRONMENT_HANDLERS } from '../hosts/environment'
import { refuseOtherSource } from '../slack/slack'
import { refuseFolderWorkspaceActivation } from '../workspaces/folder-workspace-mutations'
import { resolveJiraTarget } from '../jira/jira-target'
import { computerUseErrorRecoveryData } from '../../shared/computer/computer-use-error-recovery'
import {
  injectRejectedRefusal,
  taskNotFoundRefusal,
  taskNotStartableRefusal
} from '../../shared/orchestration/orchestration-dispatch-refusal-contract'
import { JIRA_AGENT_ACCESS_RUNTIME_CAPABILITY } from '../../shared/jira/jira-agent-capability'
import { formatCliError } from './cli-error'

const platform = process.platform
function runOn(name: NodeJS.Platform, command: string | undefined): void {
  Object.defineProperty(process, 'platform', { value: name })
  vi.stubEnv('ORCA_CLI_COMMAND', command)
}
afterEach(() => {
  Object.defineProperty(process, 'platform', { value: platform })
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

// A server words its refusals with the CLI name it knows, `orca`, whatever the caller types.
function serverFailure(
  code: string,
  build: () => { message: string; data: unknown }
): RuntimeRpcFailureError {
  const caller = process.platform
  Object.defineProperty(process, 'platform', { value: 'darwin' })
  const receipt = build()
  Object.defineProperty(process, 'platform', { value: caller })
  return rpcFailureFromResponse({
    id: 'r1',
    ok: false,
    error: { code, message: receipt.message, data: receipt.data },
    _meta: { runtimeId: 'host' }
  })
}

async function refusal(run: () => unknown): Promise<string> {
  try {
    await run()
  } catch (error) {
    return formatCliError(error)
  }
  throw new Error('expected a refusal')
}

const handlerContext = (client: RuntimeClient, flags = new Map<string, string | boolean>()) => ({
  client,
  cwd: process.cwd(),
  flags,
  json: false
})

function jiraClient(): RuntimeClient {
  const client = new RuntimeClient(process.cwd())
  vi.spyOn(client, 'call').mockImplementation((method) =>
    Promise.resolve({
      id: 'call',
      ok: true,
      result:
        method === 'status.get'
          ? { capabilities: [JIRA_AGENT_ACCESS_RUNTIME_CAPABILITY] }
          : { connected: true, viewer: null, sites: [], selectedSiteId: 'all' },
      _meta: { runtimeId: 'host' }
    })
  )
  return client
}

// Every row prints a runnable command, and the user typed `orca-ide`.
const COMMAND_WORDS = new Set(COMMAND_SPECS.map((spec) => spec.path[0]))
const BARE_ORCA = /(?<![\w.:@/-])orca (\S+)/g
function bareOrcaCommands(text: string): string[] {
  return [...text.matchAll(BARE_ORCA)].filter(([, word]) => COMMAND_WORDS.has(word)).map(([m]) => m)
}

const ROWS: [string, () => string | Promise<string>][] = [
  ['unknown command', () => unknownCommandData(COMMAND_SPECS, ['worktre', 'ps']).nextSteps.join()],
  [
    'missing subcommand',
    () =>
      refusal(() =>
        validateCommandAndFlags(
          COMMAND_SPECS,
          parseArgs(
            ['worktree'],
            COMMAND_SPECS.map((spec) => spec.path),
            COMMAND_SPECS
          )
        )
      )
  ],
  [
    'agent-context hint',
    () => formatAgentContextSummary({ schemaVersion: 1, commandCount: 2, commands: [] })
  ],
  ['linear connect', () => linearConnectCommand()],
  [
    'runtime restarting',
    () => formatCliError(runtimeRestartingError({ reason: 'update', writtenAt: 0, pid: 1 }, 1000))
  ],
  [
    'selector not found',
    () =>
      formatCliError(new RuntimeClientError('selector_not_found', 'No worktree matches nosuch.'), {
        worktreeSelector: 'nosuch'
      })
  ],
  [
    'stale terminal handle',
    () =>
      formatCliError(new RuntimeClientError('terminal_handle_stale', 'Handle is stale.'), {
        commandPath: ['terminal', 'close'],
        remoteServerSelected: false
      })
  ],
  [
    'runtime not running',
    () => formatCliError(new RuntimeClientError('runtime_unavailable', 'Cannot connect.'))
  ],
  [
    'inject rejected',
    () =>
      formatCliError(
        serverFailure('inject_rejected', () => injectRejectedRefusal('term_1', 'no_agent_detected'))
      )
  ],
  [
    'task not found',
    () =>
      formatCliError(
        serverFailure('task_not_found', () => taskNotFoundRefusal('No task.', { taskId: 'task_1' }))
      )
  ],
  [
    'task not startable after retry',
    () =>
      formatCliError(
        serverFailure('task_not_startable', () =>
          taskNotStartableRefusal('Not startable.', {
            taskId: 'task_1',
            status: 'failed',
            unmetDependencies: [],
            retryOf: 'disp_1',
            failureCount: 3
          })
        )
      )
  ],
  [
    'computer app not found',
    () => computerUseErrorRecoveryData('app_not_found')?.nextSteps.join('\n') ?? ''
  ],
  ['folder workspace activation', () => refusal(() => refuseFolderWorkspaceActivation('f1'))],
  ['jira site', () => refusal(() => resolveJiraTarget(handlerContext(jiraClient()), 'ENG-1'))],
  [
    'pair revoke usage',
    () => refusal(() => PAIR_HANDLERS['pair revoke']!(handlerContext(new RuntimeClient('/'))))
  ],
  ['slack source', () => refusal(() => refuseOtherSource('ENG-123'))],
  ['hidden pairing url', () => createPairingRedactor()('Pairing URL: pair://secret') ?? '']
]

describe('commands the CLI tells the user to run', () => {
  beforeEach(() => runOn('linux', 'orca-ide'))

  it.each(ROWS)('names orca-ide in %s', async (_name, run) => {
    const text = await run()
    expect(bareOrcaCommands(text)).toEqual([])
    expect(text).toMatch(/orca-ide /)
  })

  it('keeps the other machine on its own name', async () => {
    const flags = new Map<string, string | boolean>([['environment', 'prod']])
    const text = await refusal(() =>
      ENVIRONMENT_HANDLERS['host list']!(handlerContext(new RuntimeClient('/'), flags))
    )
    expect(text).toContain('`orca-ide host list`. It answers from this machine')
    expect(text).toContain('Run `orca host list` on that machine to see the SSH targets')
  })

  it('leaves a refusal it cannot rebuild as the server sent it', () => {
    const failure = serverFailure('inject_rejected', () => ({
      message: 'Refused by an older server.',
      data: { nextSteps: ['Run `orca status` on the host.'] }
    }))
    expect(formatCliError(failure)).toContain('Run `orca status` on the host.')
  })

  it.each([
    ['macOS', 'darwin', 'orca-ide'],
    ['an Orca terminal on Linux', 'linux', '/home/me/.config/Orca/linux-orca-cli-shim/orca']
  ] as const)('keeps orca on %s', async (_name, os, command) => {
    runOn(os, command)
    const texts = await Promise.all(ROWS.map(([, run]) => run()))
    expect(texts.join('\n')).not.toContain('orca-ide')
  })
})

import { afterEach, describe, expect, it, vi } from 'vitest'
import { RepoSelector } from '../../shared/rpc-contract/github/github-repo-target-params'
import { findCommandSpec, parseArgs, validateCommandAndFlags } from '../arguments/args'
import { buildAgentContext } from '../discovery/agent-context'
import { specPaths } from '../discovery/command-spec'
import { suggestCommands } from '../discovery/command-suggestion'
import { formatCommandHelp, formatGroupHelp } from '../discovery/help'
import { ROOT_HELP_TEXT_PRIMARY } from '../discovery/root-help-text-primary'
import { ROOT_HELP_TEXT_SECONDARY } from '../discovery/root-help-text-secondary'
import { dispatch } from '../dispatch/dispatch'
import { HANDLER_GROUPS } from '../dispatch/handler-group-manifest'
import { RuntimeClient } from '../runtime/client'
import { COMMAND_SPECS } from '../specs'

const COMMAND_PATHS = COMMAND_SPECS.flatMap((spec) => specPaths(spec))

function createClient() {
  const client = new RuntimeClient('/mock/orca', undefined, null, null)
  const call = vi.spyOn(client, 'call').mockImplementation(async () => ({
    id: 'req-1',
    ok: true,
    _meta: { runtimeId: 'mock-host' },
    result: { removed: true }
  }))
  return { client, call }
}

afterEach(() => {
  vi.restoreAllMocks()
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
    expect(RepoSelector.parse(textCall?.[1])).toEqual({ repo: 'path:/srv/wt/project' })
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
    expect(RepoSelector.parse(jsonCall?.[1])).toEqual({ repo: 'id:repo-1' })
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

    const primaryLines = ROOT_HELP_TEXT_PRIMARY.split('\n')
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
})

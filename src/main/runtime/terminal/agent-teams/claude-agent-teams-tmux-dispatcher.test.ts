import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { ClaudeAgentTeamsService } from './claude-agent-teams-service'
import type { AgentTeamsTerminalApi } from './claude-agent-teams-types'

const PRINT_ARGS = ['/bin/sh', '-c', 'printf "<%s>\\n" "$@"', 'teammate']
const SPECIAL_ARGS = ['two words', '', "single'quote", 'back\\slash']
const EXPECTED_OUTPUT = "<two words>\n<>\n<single'quote>\n<back\\slash>\n"

function createTeamHarness() {
  const service = new ClaudeAgentTeamsService()
  const team = service.createLaunchEnv({
    leaderHandle: 'leader',
    baseEnv: {},
    shimDir: '/shim',
    shimBin: null
  })
  const commands: (string | undefined)[] = []
  let nextHandle = 0
  const unexpectedTerminalCall = (): never => {
    throw new Error('unexpected terminal operation')
  }
  const api: AgentTeamsTerminalApi = {
    allocateTerminalHandle: () => `teammate-${++nextHandle}`,
    async splitTerminal(_handle, { command, preAllocatedHandle }) {
      commands.push(command)
      if (!preAllocatedHandle) {
        throw new Error('expected a preallocated teammate handle')
      }
      return { handle: preAllocatedHandle, tabId: 'tab', paneRuntimeId: 1, leafId: 'leaf' }
    },
    closeTerminal: async (handle) => ({ handle, tabId: 'tab', ptyKilled: true }),
    readTerminal: unexpectedTerminalCall,
    sendTerminal: unexpectedTerminalCall,
    focusTerminal: unexpectedTerminalCall,
    showTerminal: unexpectedTerminalCall
  }
  const tmux = (argv: string[]) =>
    service.handleTmuxCompat({ ...team, envPane: team.leaderPane, argv }, api)
  return { tmux, commands }
}

function runShell(command: string | undefined): string {
  if (!command) {
    throw new Error('expected a pane command')
  }
  return spawnSync('/bin/sh', ['-c', command], { encoding: 'utf8', timeout: 3000 }).stdout
}

describe.skipIf(process.platform === 'win32')('tmux pane commands', () => {
  it('keeps a single shell command argument as-is', async () => {
    const { tmux, commands } = createTeamHarness()

    await tmux(['split-window', '-P', '-F', '#{pane_id}', 'echo one && echo two'])

    expect(commands).toEqual(['echo one && echo two'])
  })

  it('leaves shell-safe arguments bare so every login shell parses them', async () => {
    const { tmux, commands } = createTeamHarness()

    await tmux(['split-window', '-P', '--', '/bin/echo', '--agent-id', 'a', './x/y:z', 'a+b'])

    expect(commands).toEqual(['/bin/echo --agent-id a ./x/y:z a+b'])
  })

  it('preserves separate arguments in a teammate split', async () => {
    const { tmux, commands } = createTeamHarness()

    const split = await tmux(['split-window', '-P', '--', ...PRINT_ARGS, ...SPECIAL_ARGS])

    expect(split.exitCode).toBe(0)
    expect(runShell(commands[0])).toBe(EXPECTED_OUTPUT)
  })

  it('preserves separate arguments in a teammate respawn', async () => {
    const { tmux, commands } = createTeamHarness()
    const placeholder = await tmux(['split-window', '-P', '-F', '#{pane_id}', 'cat'])
    const pane = placeholder.stdout.trim()

    const respawn = await tmux([
      'respawn-pane',
      '-k',
      '-t',
      pane,
      '--',
      ...PRINT_ARGS,
      ...SPECIAL_ARGS
    ])

    expect(respawn.exitCode).toBe(0)
    expect(commands).toHaveLength(2)
    expect(runShell(commands[1])).toBe(EXPECTED_OUTPUT)
  })
})

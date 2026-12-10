import { spawnSync } from 'node:child_process'
import { expect, it } from 'vitest'
import { ClaudeAgentTeamsService } from './claude-agent-teams-service'
import type { AgentTeamsTerminalApi } from './claude-agent-teams-types'

it.skipIf(process.platform === 'win32')(
  'preserves separate arguments in a teammate respawn',
  async () => {
    const service = new ClaudeAgentTeamsService()
    const team = service.createLaunchEnv({
      leaderHandle: 'leader',
      baseEnv: {},
      shimDir: '/shim',
      shimBin: null
    })
    let output = ''
    let nextHandle = 0
    const unused = (): never => {
      throw new Error('unexpected terminal operation')
    }
    const api: AgentTeamsTerminalApi = {
      allocateTerminalHandle: () => `teammate-${++nextHandle}`,
      async splitTerminal(_handle, { command, preAllocatedHandle }) {
        if (command && command !== 'cat') {
          const result = spawnSync('/bin/sh', ['-c', command], { encoding: 'utf8', timeout: 3000 })
          output = result.stdout
        }
        if (!preAllocatedHandle) {
          throw new Error('expected a preallocated teammate handle')
        }
        return { handle: preAllocatedHandle, tabId: 'tab', paneRuntimeId: 1, leafId: 'leaf' }
      },
      closeTerminal: async (handle) => ({ handle, tabId: 'tab', ptyKilled: true }),
      readTerminal: unused,
      sendTerminal: unused,
      focusTerminal: unused,
      showTerminal: unused
    }
    const tmux = (argv: string[]) =>
      service.handleTmuxCompat({ ...team, envPane: team.leaderPane, argv }, api)

    const placeholder = await tmux(['split-window', '-P', '-F', '#{pane_id}', 'cat'])
    const pane = placeholder.stdout.trim()
    const respawn = await tmux([
      'respawn-pane',
      '-k',
      '-t',
      pane,
      '--',
      '/bin/sh',
      '-c',
      'printf "<%s>\\n" "$@"',
      'teammate',
      'two words',
      '',
      "single'quote"
    ])

    expect(respawn.exitCode).toBe(0)
    expect(output).toBe("<two words>\n<>\n<single'quote>\n")
  }
)

import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { ClaudeAgentTeamsService } from './claude-agent-teams-service'
import type { AgentTeamsTerminalApi } from './claude-agent-teams-types'

const PRINT_ARGS = ['/bin/sh', '-c', 'printf "<%s>\\n" "$@"', 'teammate']
const SPECIAL_ARGS = ['two words', '', "single'quote", 'back\\slash']
const EXPECTED_OUTPUT = "<two words>\n<>\n<single'quote>\n<back\\slash>\n"

function createTeamHarness(options?: { shell?: string; confirmStop?: boolean }) {
  const service = new ClaudeAgentTeamsService()
  const team = service.createLaunchEnv({
    leaderHandle: 'leader',
    baseEnv: options?.shell ? { SHELL: options.shell } : {},
    shimDir: '/shim',
    shimBin: null
  })
  const commands: (string | undefined)[] = []
  const liveHandles = new Set<string>(['leader'])
  let nextHandle = 0
  let confirmStop = options?.confirmStop ?? true
  let failNextSplitWith: Error | null = null
  let splitGate: Promise<void> | null = null
  let releaseSplitGate: (() => void) | null = null
  let onSplitBlocked: (() => void) | null = null
  const unexpectedTerminalCall = (): never => {
    throw new Error('unexpected terminal operation')
  }
  const api: AgentTeamsTerminalApi = {
    allocateTerminalHandle: () => `teammate-${++nextHandle}`,
    async splitTerminal(fromHandle, { command, preAllocatedHandle }) {
      if (splitGate) {
        const gate = splitGate
        splitGate = null
        onSplitBlocked?.()
        onSplitBlocked = null
        await gate
      }
      if (!liveHandles.has(fromHandle)) {
        throw new Error('terminal_exited')
      }
      commands.push(command)
      if (failNextSplitWith) {
        const error = failNextSplitWith
        failNextSplitWith = null
        throw error
      }
      if (!preAllocatedHandle) {
        throw new Error('expected a preallocated teammate handle')
      }
      liveHandles.add(preAllocatedHandle)
      return { handle: preAllocatedHandle, tabId: 'tab', paneRuntimeId: 1, leafId: 'leaf' }
    },
    async closeTerminal(handle) {
      if (!liveHandles.has(handle)) {
        throw new Error('terminal_handle_stale')
      }
      if (confirmStop) {
        liveHandles.delete(handle)
      }
      return { handle, tabId: 'tab', ptyKilled: confirmStop }
    },
    readTerminal: unexpectedTerminalCall,
    async sendTerminal(handle, action) {
      if (!liveHandles.has(handle)) {
        throw new Error('terminal_exited')
      }
      return { handle, accepted: true, bytesWritten: action.text?.length ?? 0 }
    },
    focusTerminal: unexpectedTerminalCall,
    showTerminal: unexpectedTerminalCall,
    isTerminalLive: (handle) => liveHandles.has(handle)
  }
  const tmux = (argv: string[]) =>
    service.handleTmuxCompat({ ...team, envPane: team.leaderPane, argv }, api)
  return {
    tmux,
    commands,
    liveHandles,
    holdNextSplit: (): { entered: Promise<void>; release: () => void } => {
      const entered = new Promise<void>((resolve) => {
        onSplitBlocked = resolve
      })
      splitGate = new Promise<void>((resolve) => {
        releaseSplitGate = resolve
      })
      return {
        entered,
        release: () => {
          releaseSplitGate?.()
          releaseSplitGate = null
        }
      }
    },
    setConfirmStop: (value: boolean) => {
      confirmStop = value
    },
    failNextSplit: (error: Error) => {
      failNextSplitWith = error
    }
  }
}

function runShell(command: string | undefined): string {
  if (!command) {
    throw new Error('expected a pane command')
  }
  return spawnSync('/bin/sh', ['-c', command], { encoding: 'utf8', timeout: 3000 }).stdout
}

describe.skipIf(process.platform === 'win32')('tmux pane commands', () => {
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

describe('agent-teams tmux concurrency and lifecycle invariants', () => {
  it('resolves clustered show-options -Av default-shell and quiet unknown options', async () => {
    const { tmux } = createTeamHarness({ shell: '/bin/zsh' })

    expect(await tmux(['show-options', '-Av', 'default-shell'])).toMatchObject({
      exitCode: 0,
      stdout: '/bin/zsh\n'
    })
    expect(await tmux(['show-options', '-gq', 'unknown-opt'])).toMatchObject({
      exitCode: 0,
      stdout: ''
    })
    expect((await tmux(['show-options', '-g', 'unknown-opt'])).exitCode).toBe(1)
  })

  it('serializes parallel respawn-pane and split-window calls so sibling handles never race', async () => {
    const { tmux, holdNextSplit } = createTeamHarness()
    const p2 = (
      await tmux(['split-window', '-d', '-t', '%1', '-h', '-P', '-F', '#{pane_id}', '--', 'cat'])
    ).stdout.trim()
    const p3 = (
      await tmux(['split-window', '-d', '-t', '%1', '-h', '-P', '-F', '#{pane_id}', '--', 'cat'])
    ).stdout.trim()

    const gate = holdNextSplit()
    const pending = Promise.all([
      tmux(['respawn-pane', '-k', '-t', p2, '--', 'claude-1']),
      tmux(['respawn-pane', '-k', '-t', p3, '--', 'claude-2']),
      tmux(['split-window', '-d', '-t', '%1', '-h', '-P', '-F', '#{pane_id}', '--', 'cat']),
      tmux(['unsupported-cmd'])
    ])
    await gate.entered
    gate.release()
    const [r2, r3, s4, bad] = await pending

    expect(r2.exitCode).toBe(0)
    expect(r3.exitCode).toBe(0)
    expect(s4).toMatchObject({ exitCode: 0, stdout: '%4\n' })
    expect(bad.exitCode).toBe(1)
    expect((await tmux(['send-keys', '-t', p3, 'hi'])).exitCode).toBe(0)
  })

  it('skips dead split sources before spawning without pruning a live source on child exit', async () => {
    const { tmux, commands, liveHandles, failNextSplit } = createTeamHarness()
    await tmux(['split-window', '-d', '-t', '%1', '-h', '-P', '-F', '#{pane_id}', '--', 'cat'])
    const p3 = (
      await tmux(['split-window', '-d', '-t', '%1', '-h', '-P', '-F', '#{pane_id}', '--', 'cat'])
    ).stdout.trim()

    // User closes p2; p3 respawn skips dead p2, falls back to leader, and runs claude-2 once.
    liveHandles.delete('teammate-1')
    const countBefore = commands.length
    expect((await tmux(['respawn-pane', '-k', '-t', p3, '--', 'claude-2'])).exitCode).toBe(0)
    expect(commands.slice(countBefore)).toEqual(['claude-2'])
    expect((await tmux(['list-panes', '-t', '@0', '-F', '#{pane_id}'])).stdout).toBe('%1\n%3\n')

    // Child exit on a LIVE source must NOT prune p3 or retry the command.
    failNextSplit(new Error('terminal_exited'))
    const beforeChildFail = commands.length
    const failed = await tmux([
      'split-window',
      '-d',
      '-t',
      '%1',
      '-h',
      '-P',
      '-F',
      '#{pane_id}',
      '--',
      'flaky'
    ])
    expect(failed.exitCode).toBe(1)
    expect(commands.slice(beforeChildFail)).toEqual(['flaky'])
    expect((await tmux(['list-panes', '-t', '@0', '-F', '#{pane_id}'])).stdout).toBe('%1\n%3\n')
  })

  it('keeps unconfirmed stops sticky across respawn-pane and kill-pane and rejects kill-pane -a', async () => {
    const { tmux, liveHandles, setConfirmStop } = createTeamHarness()
    const p2 = (
      await tmux(['split-window', '-d', '-t', '%1', '-h', '-P', '-F', '#{pane_id}', '--', 'cat'])
    ).stdout.trim()
    const p3 = (
      await tmux(['split-window', '-d', '-t', '%1', '-h', '-P', '-F', '#{pane_id}', '--', 'cat'])
    ).stdout.trim()

    // Blocked respawn stays blocked even if kill-pane subsequently sees a stale handle.
    setConfirmStop(false)
    expect((await tmux(['respawn-pane', '-k', '-t', p2, '--', 'claude-1'])).exitCode).toBe(1)
    liveHandles.delete('teammate-1')
    expect((await tmux(['kill-pane', '-t', p2])).exitCode).toBe(1)

    // Failed kill also blocks a subsequent respawn even if the handle goes stale.
    expect((await tmux(['kill-pane', '-t', p3])).exitCode).toBe(1)
    liveHandles.delete('teammate-2')
    expect((await tmux(['respawn-pane', '-k', '-t', p3, '--', 'claude-2'])).exitCode).toBe(1)

    // kill-pane -a must refuse loudly instead of killing the target pane.
    expect((await tmux(['kill-pane', '-a', '-t', '%1'])).stderr).toContain('unsupported flag: -a')
  })
})

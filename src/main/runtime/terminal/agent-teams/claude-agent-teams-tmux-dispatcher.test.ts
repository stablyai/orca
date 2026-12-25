import { spawnSync } from 'node:child_process'
import { describe, expect, it } from 'vitest'
import { ClaudeAgentTeamsService } from './claude-agent-teams-service'
import type { AgentTeamsTerminalApi, TerminalSourceState } from './claude-agent-teams-types'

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
  const closedHandles: string[] = []
  const handleStates = new Map<string, TerminalSourceState>([['leader', 'live']])
  let nextHandle = 0
  let confirmStop = options?.confirmStop ?? true
  let failNextCloseWith: Error | null = null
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
      if (handleStates.get(fromHandle) !== 'live') {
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
      handleStates.set(preAllocatedHandle, 'live')
      return { handle: preAllocatedHandle, tabId: 'tab', paneRuntimeId: 1, leafId: 'leaf' }
    },
    async closeTerminal(handle) {
      closedHandles.push(handle)
      if (failNextCloseWith) {
        const error = failNextCloseWith
        failNextCloseWith = null
        throw error
      }
      if (handleStates.get(handle) !== 'live') {
        throw new Error('terminal_handle_stale')
      }
      if (confirmStop) {
        handleStates.set(handle, 'exited')
      }
      return { handle, tabId: 'tab', ptyKilled: confirmStop }
    },
    readTerminal: unexpectedTerminalCall,
    async sendTerminal(handle, action) {
      if (handleStates.get(handle) !== 'live') {
        throw new Error('terminal_exited')
      }
      return { handle, accepted: true, bytesWritten: action.text?.length ?? 0 }
    },
    focusTerminal: unexpectedTerminalCall,
    showTerminal: unexpectedTerminalCall,
    probeTerminalSource: (handle) => handleStates.get(handle) ?? 'unavailable'
  }
  const tmux = (argv: string[], signal?: AbortSignal) =>
    service.handleTmuxCompat({ ...team, envPane: team.leaderPane, argv }, api, signal)
  return {
    tmux,
    commands,
    closedHandles,
    getHandleState: (handle: string) => handleStates.get(handle),
    setHandleState: (handle: string, state: TerminalSourceState) => {
      handleStates.set(handle, state)
    },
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
    failNextClose: (error: Error) => {
      failNextCloseWith = error
    },
    holdsHandle: (handle: string) => service.holdsHandle(handle),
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

  it('skips unavailable sources without pruning, prunes confirmed exits, and never replays post-spawn errors', async () => {
    const { tmux, commands, setHandleState, failNextSplit } = createTeamHarness()
    await tmux(['split-window', '-d', '-t', '%1', '-h', '-P', '-F', '#{pane_id}', '--', 'cat'])
    const p3 = (
      await tmux(['split-window', '-d', '-t', '%1', '-h', '-P', '-F', '#{pane_id}', '--', 'cat'])
    ).stdout.trim()

    // Unobserved disconnect skips p2 as split source without dropping its team entry.
    setHandleState('teammate-1', 'unavailable')
    expect((await tmux(['respawn-pane', '-k', '-t', p3, '--', 'claude-2'])).exitCode).toBe(0)
    expect((await tmux(['list-panes', '-t', '@0', '-F', '#{pane_id}'])).stdout).toBe('%1\n%2\n%3\n')

    // Confirmed exit prunes p2 before spawning and runs the command once.
    setHandleState('teammate-1', 'exited')
    const countBefore = commands.length
    expect((await tmux(['respawn-pane', '-k', '-t', p3, '--', 'claude-2b'])).exitCode).toBe(0)
    expect(commands.slice(countBefore)).toEqual(['claude-2b'])

    // Post-spawn terminal_split_source_not_found must not replay the command or prune p3.
    failNextSplit(new Error('terminal_split_source_not_found'))
    const beforeFail = commands.length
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
      'once-only'
    ])
    expect(failed.exitCode).toBe(1)
    expect(commands.slice(beforeFail)).toEqual(['once-only'])
    expect((await tmux(['list-panes', '-t', '@0', '-F', '#{pane_id}'])).stdout).toContain('%3')
  })

  it('aborts queued commands whose caller timed out before starting an orphan split', async () => {
    const { tmux, commands, holdNextSplit } = createTeamHarness()
    const gate = holdNextSplit()
    const controller = new AbortController()

    const first = tmux([
      'split-window',
      '-d',
      '-t',
      '%1',
      '-h',
      '-P',
      '-F',
      '#{pane_id}',
      '--',
      'first'
    ])
    const aborted = tmux(
      ['split-window', '-d', '-t', '%1', '-h', '-P', '-F', '#{pane_id}', '--', 'aborted'],
      controller.signal
    )
    await gate.entered
    controller.abort()
    const abortedResult = await aborted
    gate.release()
    const firstResult = await first

    expect(abortedResult.exitCode).toBe(1)
    expect(firstResult.exitCode).toBe(0)
    expect(commands).toEqual(['first'])
  })

  it('keeps unconfirmed stops sticky across respawn-pane and kill-pane and rejects kill-pane -a', async () => {
    const { tmux, setHandleState, setConfirmStop } = createTeamHarness()
    const p2 = (
      await tmux(['split-window', '-d', '-t', '%1', '-h', '-P', '-F', '#{pane_id}', '--', 'cat'])
    ).stdout.trim()
    const p3 = (
      await tmux(['split-window', '-d', '-t', '%1', '-h', '-P', '-F', '#{pane_id}', '--', 'cat'])
    ).stdout.trim()

    // Blocked respawn stays blocked even if kill-pane subsequently sees a stale handle.
    setConfirmStop(false)
    expect((await tmux(['respawn-pane', '-k', '-t', p2, '--', 'claude-1'])).exitCode).toBe(1)
    setHandleState('teammate-1', 'exited')
    expect((await tmux(['kill-pane', '-t', p2])).exitCode).toBe(1)

    // Failed kill also blocks a subsequent respawn even if the handle goes stale.
    expect((await tmux(['kill-pane', '-t', p3])).exitCode).toBe(1)
    setHandleState('teammate-2', 'exited')
    expect((await tmux(['respawn-pane', '-k', '-t', p3, '--', 'claude-2'])).exitCode).toBe(1)

    // kill-pane -a must refuse loudly instead of killing the target pane.
    expect((await tmux(['kill-pane', '-a', '-t', '%1'])).stderr).toContain('unsupported flag: -a')
  })
})

describe('tmux split/respawn abort cleanup', () => {
  it('closes an orphan split-window pane when aborted mid-flight and keeps team state clean', async () => {
    const { tmux, closedHandles, getHandleState, holdNextSplit } = createTeamHarness()
    const gate = holdNextSplit()
    const controller = new AbortController()
    const abortedSplit = tmux(
      ['split-window', '-d', '-t', '%1', '-h', '-P', '-F', '#{pane_id}', '--', 'cat'],
      controller.signal
    )
    await gate.entered
    controller.abort()
    const abortedResult = await abortedSplit
    gate.release()

    // Drain team.queue before asserting orphan cleanup finished.
    const panesAfter = await tmux(['list-panes', '-t', '@0', '-F', '#{pane_id}'])
    expect(abortedResult.exitCode).toBe(1)
    expect(closedHandles).toEqual(['teammate-1'])
    expect(getHandleState('teammate-1')).toBe('exited')
    expect(panesAfter.stdout).toBe('%1\n')
  })

  it('closes a respawn-pane replacement and removes the pane when aborted mid-flight', async () => {
    const { tmux, closedHandles, getHandleState, holdNextSplit } = createTeamHarness()
    const p2 = (
      await tmux(['split-window', '-d', '-t', '%1', '-h', '-P', '-F', '#{pane_id}', '--', 'cat'])
    ).stdout.trim()
    const gate = holdNextSplit()
    const controller = new AbortController()
    const abortedRespawn = tmux(
      ['respawn-pane', '-k', '-t', p2, '--', 'claude-1'],
      controller.signal
    )
    await gate.entered
    controller.abort()
    const abortedResult = await abortedRespawn
    gate.release()

    const panesAfter = await tmux(['list-panes', '-t', '@0', '-F', '#{pane_id}'])
    expect(abortedResult.exitCode).toBe(1)
    expect(closedHandles).toEqual(['teammate-1', 'teammate-2'])
    expect(getHandleState('teammate-2')).toBe('exited')
    expect(panesAfter.stdout).toBe('%1\n')
  })

  it.each(['split-window', 'respawn-pane'] as const)(
    'keeps an aborted %s terminal addressable until its stop is confirmed',
    async (command) => {
      for (const failure of ['unconfirmed', 'throws'] as const) {
        const harness = createTeamHarness()
        const { tmux, getHandleState, holdNextSplit, holdsHandle } = harness
        const list = async () => (await tmux(['list-panes', '-t', '@0', '-F', '#{pane_id}'])).stdout
        const respawn = command === 'respawn-pane'
        if (respawn) {
          await tmux(['split-window', '-d', '-t', '%1', '-h', '--', 'cat'])
        }
        const survivor = respawn ? 'teammate-2' : 'teammate-1'
        const gate = holdNextSplit()
        const controller = new AbortController()
        const aborted = tmux(
          respawn
            ? ['respawn-pane', '-k', '-t', '%2', '--', 'claude-1']
            : ['split-window', '-d', '-t', '%1', '-h', '--', 'cat'],
          controller.signal
        )
        await gate.entered
        controller.abort()
        if (failure === 'unconfirmed') {
          harness.setConfirmStop(false)
        } else {
          harness.failNextClose(new Error('runtime_unavailable'))
        }
        gate.release()

        expect((await aborted).exitCode).toBe(1)
        expect(await list()).toBe('%1\n%2\n')
        expect(getHandleState(survivor)).toBe('live')
        expect(holdsHandle(survivor)).toBe(true)

        harness.setConfirmStop(true)
        expect((await tmux(['kill-pane', '-t', '%2'])).exitCode).toBe(0)
        expect(getHandleState(survivor)).toBe('exited')
        expect(await list()).toBe('%1\n')
      }
    }
  )
})

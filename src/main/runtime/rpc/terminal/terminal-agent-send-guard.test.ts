import { afterEach, expect, it, vi } from 'vitest'
import {
  clientOnlyUnverifiableInspection,
  type TerminalProcessInspection
} from '../../../../shared/terminal/pty/lifecycle/terminal-process-inspection'
import { assertTerminalAgentSendable } from './terminal-agent-send-guard'
import { getTerminalSendGuardRefusedReason } from '../methods/terminal/terminal-input-delivery'

afterEach(() => vi.useRealTimers())

async function guardResult(
  inspect: () => Promise<TerminalProcessInspection>,
  status = async () => ({
    handle: 'term_current',
    isRunningAgent: false,
    status: null
  }),
  advance: () => Promise<unknown> = () => vi.advanceTimersByTimeAsync(1050)
) {
  vi.useFakeTimers()
  const runtime = {
    getTerminalAgentStatus: status,
    inspectTerminalProcess: inspect,
    isTerminalAgentApprovalUnseen: async () => false
  }
  const observed = assertTerminalAgentSendable({
    runtime,
    handle: 'term_current',
    assertWritable: () => {}
  }).then(
    () => 'sent',
    (error: Error) => getTerminalSendGuardRefusedReason(error) ?? error.message
  )
  await advance()
  return Promise.race([observed, Promise.resolve('still waiting')])
}

it('reports a legacy daemon or lost transport as unverified while a confirmed shell is an absent agent', async () => {
  await expect(guardResult(async () => clientOnlyUnverifiableInspection('old_host'))).resolves.toBe(
    'status-unavailable'
  )
  await expect(
    guardResult(async () => {
      throw Object.assign(new Error('socket closed'), { code: 'socket_closed' })
    })
  ).resolves.toBe('status-unavailable')
  await expect(
    guardResult(async () => ({ foregroundProcess: 'zsh', hasChildProcesses: false }))
  ).resolves.toBe('no-agent')
})

it('reports a terminal that disappeared during inspection as unwritable in both host representations', async () => {
  await expect(
    guardResult(async () => clientOnlyUnverifiableInspection('terminal_gone'))
  ).resolves.toBe('terminal_guard_not_writable')
  await expect(
    guardResult(async () => {
      throw new Error('terminal_gone')
    })
  ).resolves.toBe('terminal_guard_not_writable')
})

it('refuses without a second wait window when either a status read or the foreground read never settles', async () => {
  await expect(guardResult(() => new Promise(() => {}))).resolves.toBe('status-unavailable')
  await expect(
    guardResult(
      () => new Promise(() => {}),
      () => new Promise(() => {})
    )
  ).resolves.toBe('status-unavailable')
})

it('an old successful reply with no foreground name or proof of a shell stays unknown', async () => {
  await expect(
    guardResult(async () => ({ foregroundProcess: null, hasChildProcesses: false }))
  ).resolves.toBe('status-unavailable')
})

it('a starting agent with no positive status on the first read is admitted only after a later positive check', async () => {
  const status = vi
    .fn()
    .mockResolvedValueOnce({ handle: 'term_current', isRunningAgent: false, status: null })
    .mockResolvedValue({ handle: 'term_current', isRunningAgent: true, status: null })
  await expect(
    guardResult(async () => ({ foregroundProcess: 'codex', hasChildProcesses: true }), status)
  ).resolves.toBe('sent')
})

it.each([true, false])(
  'checks late positive status independently of a stalled foreground inspection (agent responds: %s)',
  async (responds) => {
    let firstRead: number | undefined
    const status = async () => {
      firstRead ??= Date.now()
      const finalRead = Date.now() - firstRead >= 950
      if (finalRead && !responds) {
        return new Promise<never>(() => {})
      }
      return { handle: 'term_current', isRunningAgent: finalRead, status: null }
    }
    await expect(guardResult(() => new Promise(() => {}), status)).resolves.toBe(
      responds ? 'sent' : 'status-unavailable'
    )
  }
)

it.each([
  [950, 1005],
  [1000, 1040]
])(
  'receives a positive status from %s ms by %s ms while foreground inspection stalls',
  async (startedAt, receivedAt) => {
    const negative = { handle: 'term_current', isRunningAgent: false, status: null }
    const reply = Promise.withResolvers<typeof negative>()
    let agentStarted = false
    let waitingForStatus = false
    const status = async () => {
      if (!agentStarted) {
        return negative
      }
      waitingForStatus = true
      return reply.promise
    }
    const advance = async () => {
      await vi.advanceTimersByTimeAsync(startedAt)
      agentStarted = true
      await vi.advanceTimersByTimeAsync(receivedAt - startedAt)
      if (waitingForStatus) {
        reply.resolve({ ...negative, isRunningAgent: true })
      }
      await vi.advanceTimersByTimeAsync(1050 - receivedAt)
    }
    await expect(guardResult(() => new Promise(() => {}), status, advance)).resolves.toBe('sent')
  }
)

it.each([950, 1050])(
  'uses verified shell evidence when a later status read would stall at %s ms',
  async (unresponsiveAt) => {
    let firstRead: number | undefined
    const status = async () => {
      firstRead ??= Date.now()
      if (Date.now() - firstRead >= unresponsiveAt) {
        return new Promise<never>(() => {})
      }
      return { handle: 'term_current', isRunningAgent: false, status: null }
    }
    await expect(
      guardResult(async () => ({ foregroundProcess: 'zsh', hasChildProcesses: false }), status)
    ).resolves.toBe('no-agent')
  }
)

it('admits an immediately available positive observation in the last timer turn before expiry', async () => {
  let firstRead: number | undefined
  const status = async () => {
    firstRead ??= Date.now()
    return { handle: 'term_current', isRunningAgent: Date.now() - firstRead >= 1040, status: null }
  }
  await expect(guardResult(() => new Promise(() => {}), status)).resolves.toBe('sent')
})

it.each([true, false])(
  'a slow negative returned just before the final window cannot skip the reserved checks (agent starts: %s)',
  async (starts) => {
    const negative = { handle: 'term_current', isRunningAgent: false, status: null }
    const firstStatus = Promise.withResolvers<typeof negative>()
    const laterStatus = Promise.withResolvers<typeof negative>()
    const shell = Promise.withResolvers<TerminalProcessInspection>()
    let initial = true
    let ready = false
    let waitingForStatus = false
    let waitingForInspection = false
    const status = async () => {
      if (initial) {
        initial = false
        return firstStatus.promise
      }
      if (!ready) {
        return negative
      }
      waitingForStatus = true
      return laterStatus.promise
    }
    const inspect = () => {
      waitingForInspection = true
      return shell.promise
    }
    const advance = async () => {
      await vi.advanceTimersByTimeAsync(899)
      firstStatus.resolve(negative)
      await vi.advanceTimersByTimeAsync(31)
      if (waitingForInspection) {
        shell.resolve({ foregroundProcess: 'zsh', hasChildProcesses: false })
      }
      await vi.advanceTimersByTimeAsync(20)
      ready = starts
      await vi.advanceTimersByTimeAsync(35)
      if (waitingForStatus) {
        laterStatus.resolve({ ...negative, isRunningAgent: true })
      }
      await vi.advanceTimersByTimeAsync(65)
    }
    await expect(guardResult(inspect, status, advance)).resolves.toBe(starts ? 'sent' : 'no-agent')
  }
)

it('starts the final inspection even when the first status retry inside its window never replies', async () => {
  const negative = { handle: 'term_current', isRunningAgent: false, status: null }
  const beforeWindow = Promise.withResolvers<typeof negative>()
  let initial = true
  const status = () => {
    if (initial) {
      initial = false
      return beforeWindow.promise
    }
    return new Promise<never>(() => {})
  }
  const advance = async () => {
    await vi.advanceTimersByTimeAsync(899)
    beforeWindow.resolve(negative)
    await vi.advanceTimersByTimeAsync(151)
  }
  await expect(
    guardResult(
      async () => ({ foregroundProcess: 'bash', hasChildProcesses: false }),
      status,
      advance
    )
  ).resolves.toBe('no-agent')
})

it('does not lose foreground evidence when an earlier status retry stays pending across the final window', async () => {
  let firstRead: number | undefined
  const status = async () => {
    firstRead ??= Date.now()
    if (Date.now() - firstRead >= 750) {
      return new Promise<never>(() => {})
    }
    return { handle: 'term_current', isRunningAgent: false, status: null }
  }
  await expect(
    guardResult(async () => ({ foregroundProcess: 'bash', hasChildProcesses: false }), status)
  ).resolves.toBe('no-agent')
})

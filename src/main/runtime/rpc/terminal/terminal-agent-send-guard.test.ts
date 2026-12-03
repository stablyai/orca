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
  })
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
  await vi.advanceTimersByTimeAsync(1050)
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

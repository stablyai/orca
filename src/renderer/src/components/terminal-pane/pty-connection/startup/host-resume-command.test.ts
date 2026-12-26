import { it, expect } from 'vitest'
import { connectFresh, retryResumeSource } from './host-resume-command'
import type { PtyTransport } from '../../pty-transport/pty-transport-types'

it.each(['required', 'remounted', 'cancelled', 'accepted', 'unknown'] as const)(
  'transfers a pending resume exactly once only after a refused start (%s)',
  async (outcome) => {
    const source = { cancelled: false }
    const pending = { command: 'claude --resume original', resumeSource: source }
    const started: string[] = []
    const connect: PtyTransport['connect'] = async (options) => {
      if (options.command) {
        started.push(options.command)
        return 'second'
      }
      if (outcome === 'accepted') {
        return 'first'
      }
      if (outcome === 'remounted') {
        pane.transportStreamGeneration++
      }
      if (outcome === 'cancelled') {
        source.cancelled = true
      }
      options.callbacks.onError?.(
        outcome === 'unknown' ? 'timeout' : 'terminal_resume_command_required'
      )
      return undefined
    }
    const pane: Parameters<typeof connectFresh>[0] = {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only connect is used before a PTY has been returned.
      transport: { connect } as PtyTransport,
      pendingStartupCommand: pending,
      disposed: false,
      transportStreamGeneration: 1,
      paneStartup: null
    }
    const result = await connectFresh(pane, {
      url: '',
      launchAgent: 'claude',
      resumeProviderSession: { key: 'session_id', id: 'original' },
      callbacks: {}
    })
    expect(started).toEqual(outcome === 'required' ? [pending.command] : [])
    expect(pane.pendingStartupCommand).toBe(outcome === 'required' ? null : pending)
    expect(result).toBe(
      outcome === 'required' ? 'second' : outcome === 'accepted' ? 'first' : undefined
    )
  }
)

it('keeps a refused restore available when the window has no saved command', () => {
  const errors: string[] = []
  const attempts: string[] = []
  const source = retryResumeSource(
    {
      paneStartup: null,
      buildColdRestoreAgentResumeStartup: () => null,
      reportError: (message) => {
        errors.push(message)
      },
      settlePaneAttachAttempt: (result) => {
        attempts.push(result)
      }
    },
    'terminal_resume_command_required'
  )
  expect({ source, errors, attempts }).toEqual({
    source: null,
    errors: ['terminal_resume_command_required'],
    attempts: ['failed']
  })
})

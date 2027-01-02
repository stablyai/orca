import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PaneForegroundAgentEntry } from '@/store/slices/agent-status/pane-authority/pane-foreground-agent'
import { FOREGROUND_COMMAND_READS } from '#shared/terminal/pty/foreground/foreground-command-settle'
import { hasCtrlEnterCsiUAuthorityForPane } from '../../../input/keyboard/terminal-ctrl-enter'
import { agentUsesWindowsConptyCsiURouting } from '../windows-conpty-routing-policy'
import { createPaneForegroundAgentTracker } from './pane-foreground-agent-tracker'
import type { PaneForegroundAgentTrackerDeps } from './pane-foreground-agent-tracker-contract'

const VISIBLE_PTY_SETTLE_MS = 350

const localPaneDeps = {
  isTrackablePtyId: () => true,
  isRemotePtyId: () => false,
  getExpectedIncarnationId: () => null,
  getPublishedEntry: () => undefined,
  onAgentProcessRead: () => undefined,
  onForegroundProcessObserved: () => undefined,
  hasKnownAgentIdentity: () => false,
  onConfirmedShellForeground: () => undefined,
  onCommandFinishedUnavailable: () => undefined
} satisfies Partial<PaneForegroundAgentTrackerDeps>

describe('Windows ConPTY CSI-u foreground routing confirmation tracker', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('vetoes stale explicit agent titles when fresh confirmation proves a shell immediately or on retries', async () => {
    for (const mode of ['visible-immediate', 'visible-retry', 'command-retry'] as const) {
      let published: PaneForegroundAgentEntry | undefined
      const settled = vi.fn<(outcome: 'agent' | 'shell' | 'inconclusive') => void>()
      const confirmForegroundProcess = vi.fn<() => Promise<string | null>>()
      if (mode === 'visible-retry') {
        confirmForegroundProcess.mockResolvedValueOnce(null).mockResolvedValue('pwsh.exe')
      } else {
        confirmForegroundProcess.mockResolvedValue('pwsh.exe')
      }

      const tracker = createPaneForegroundAgentTracker({
        ...localPaneDeps,
        getPtyId: () => 'pty-1',
        readForegroundProcess: async () => 'claude',
        confirmForegroundProcess,
        publish: (entry) => {
          published = entry
        },
        needsRoutingConfirmationForAgent: (agent) => agentUsesWindowsConptyCsiURouting(agent),
        onVisibleForegroundSettled: settled
      })

      if (mode === 'command-retry') {
        tracker.onCommandStarted(null)
        await vi.advanceTimersByTimeAsync(
          FOREGROUND_COMMAND_READS.settleMs +
            FOREGROUND_COMMAND_READS.retryDelaysMs.reduce((a, b) => a + b, 0)
        )
      } else {
        tracker.onVisiblePtyBound(false)
        await vi.advanceTimersByTimeAsync(
          VISIBLE_PTY_SETTLE_MS + FOREGROUND_COMMAND_READS.retryDelaysMs.reduce((a, b) => a + b, 0)
        )
        expect(settled).toHaveBeenCalledWith('inconclusive')
      }

      expect(published).toEqual({
        agent: null,
        routingRevoked: true,
        shellForeground: false
      })
      expect(
        hasCtrlEnterCsiUAuthorityForPane(
          { paneForegroundAgentByPaneKey: { 'tab:leaf': published } },
          'tab:leaf',
          '✳ Claude Code'
        )
      ).toBe(false)
    }
  })

  it.each(['visible-pty', 'command-finished'] as const)(
    'revokes stale Codex evidence when a Bun process is confirmed by %s',
    async (reason) => {
      let published: PaneForegroundAgentEntry = { agent: 'codex', shellForeground: false }
      const tracker = createPaneForegroundAgentTracker({
        ...localPaneDeps,
        getPtyId: () => 'pty-1',
        readForegroundProcess: async () => 'bun',
        confirmForegroundProcess: async () => 'bun',
        getPublishedEntry: () => published,
        hasKnownAgentIdentity: () => true,
        publish: (entry) => {
          published = entry
        },
        needsRoutingConfirmationForAgent: agentUsesWindowsConptyCsiURouting,
        onVisibleForegroundSettled: () => undefined
      })
      if (reason === 'visible-pty') {
        tracker.onVisiblePtyBound()
      } else {
        tracker.onCommandFinished()
      }
      await vi.runAllTimersAsync()
      expect(published).toEqual({ agent: null, routingRevoked: true, shellForeground: false })
    }
  )

  it('revokes stale launch or hook identity when a Bun process is confirmed', async () => {
    let published: PaneForegroundAgentEntry | undefined
    const tracker = createPaneForegroundAgentTracker({
      ...localPaneDeps,
      getPtyId: () => 'pty-1',
      readForegroundProcess: async () => 'bun',
      confirmForegroundProcess: async () => 'bun',
      getPublishedEntry: () => published,
      hasKnownAgentIdentity: () => true,
      getKnownAgentIdentity: () => 'codex',
      publish: (entry) => {
        published = entry
      },
      needsRoutingConfirmationForAgent: agentUsesWindowsConptyCsiURouting,
      onVisibleForegroundSettled: () => undefined
    })
    tracker.onVisiblePtyBound()
    await vi.runAllTimersAsync()
    expect(published).toEqual({ agent: null, routingRevoked: true, shellForeground: false })
  })

  it('fences an in-flight confirmation if the PTY rebinds before confirmation resolves', async () => {
    let ptyId: string | null = 'pty-1'
    let resolveConfirm: (value: string | null) => void = () => {}
    const publish = vi.fn<(entry: PaneForegroundAgentEntry) => void>()
    const settled = vi.fn<(outcome: 'agent' | 'shell' | 'inconclusive') => void>()

    const tracker = createPaneForegroundAgentTracker({
      ...localPaneDeps,
      getPtyId: () => ptyId,
      readForegroundProcess: async () => 'claude',
      confirmForegroundProcess: () =>
        new Promise<string | null>((resolve) => {
          resolveConfirm = resolve
        }),
      publish,
      needsRoutingConfirmationForAgent: (agent) => agentUsesWindowsConptyCsiURouting(agent),
      onVisibleForegroundSettled: settled
    })

    tracker.onVisiblePtyBound(false)
    await vi.advanceTimersByTimeAsync(VISIBLE_PTY_SETTLE_MS)

    ptyId = 'pty-2'
    resolveConfirm('claude')
    await vi.advanceTimersByTimeAsync(1)

    expect(publish).not.toHaveBeenCalled()
    expect(settled).toHaveBeenCalledWith('inconclusive')
  })
})

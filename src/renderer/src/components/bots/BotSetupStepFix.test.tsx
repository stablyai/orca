// @vitest-environment happy-dom
import { useMemo } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import type { AgentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import {
  botSetupRefusal,
  botSetupSteps,
  type BotSetupStep
} from '../../../../shared/bots/bot-setup-steps'
import {
  NativeChatHostSetupContext,
  type NativeChatHostSetup
} from '../native-chat/host-access/native-chat-host-setup'
import { useNativeChatCommandReset } from '../native-chat/host-access/native-chat-command-reset'
import { BotSetupStepFix } from './BotSetupStepFix'

const mocks = vi.hoisted(() => ({
  write: vi.fn(async (_updates: unknown) => {}),
  rpc: vi.fn(async (..._args: unknown[]) => ({})),
  success: vi.fn(),
  error: vi.fn()
}))

vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => ({
      settings: { agentCmdOverrides: { claude: 'cc' } },
      updateSettingsOrThrow: mocks.write
    })
  }
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: mocks.rpc }))
vi.mock('sonner', () => ({ toast: { success: mocks.success, error: mocks.error } }))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const bot: Bot = {
  id: 'bot-builder',
  name: 'Bot builder',
  hostId: 'local',
  folder: 'bot-builder',
  folderWorkspaceId: 'fw-builder',
  agent: 'claude',
  avatar: null,
  paused: false,
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  linear: null,
  github: null,
  chatSessionId: null,
  createdAt: 1,
  updatedAt: 1
}

// As the journal stores a rejected kickoff: the whole fact.
const rejection: AgentSessionFailureFact = { kind: 'agentCommandExited', agentCommand: 'cc' }

// The card's start step as the host's refused kickoff makes it.
function refusedStart(clientMessageId: string): BotSetupStep {
  const refused = botSetupRefusal({
    isWorking: false,
    submissions: [
      {
        clientMessageId,
        dispatchState: 'rejected',
        reason: 'Claude stopped before it finished starting.',
        rejection
      }
    ]
  })
  return botSetupSteps({ turn: [], ended: true, agentReady: false, refused }).start
}

function Card({ step }: { step: BotSetupStep }): React.JSX.Element {
  const resetCommand = useNativeChatCommandReset({ agent: 'claude', target: { kind: 'local' } })
  const setup = useMemo<NativeChatHostSetup>(
    () => ({ signIn: null, install: null, resetCommand }),
    [resetCommand]
  )
  return (
    <NativeChatHostSetupContext.Provider value={setup}>
      <BotSetupStepFix bot={bot} step={step} />
    </NativeChatHostSetupContext.Provider>
  )
}

const tryAgainButton = () => screen.queryByRole('button', { name: /Try again/ })
const resetButton = () => screen.queryByRole('button', { name: 'Use default command' })

function press(button: HTMLElement | null): void {
  if (!button) {
    throw new Error('button not shown')
  }
  fireEvent.click(button)
}

describe('a bot setup card whose kickoff a custom Command stopped', () => {
  it('offers Try again for that kickoff only once the reset is acknowledged', async () => {
    const acknowledged = Promise.withResolvers<void>()
    mocks.write.mockReturnValueOnce(acknowledged.promise)
    const step = refusedStart('kickoff-1')
    const { rerender } = render(<Card step={step} />)
    expect(resetButton()).not.toBeNull()
    expect(tryAgainButton()).toBeNull()
    press(resetButton())
    expect(mocks.write).toHaveBeenCalledOnce()
    expect(mocks.rpc).not.toHaveBeenCalled()
    expect(tryAgainButton()).toBeNull()
    await act(async () => acknowledged.resolve())
    await waitFor(() => expect(tryAgainButton()).not.toBeNull())
    expect(resetButton()).toBeNull()
    expect(mocks.rpc).not.toHaveBeenCalled()
    press(tryAgainButton())
    await waitFor(() =>
      expect(mocks.rpc).toHaveBeenCalledWith({ kind: 'local' }, 'bots.kickoff.retry', {
        botId: bot.id
      })
    )
    // The next refused kickoff is its own failure: it offers the reset again.
    rerender(<Card step={refusedStart('kickoff-2')} />)
    expect(resetButton()).not.toBeNull()
    expect(tryAgainButton()).toBeNull()
  })

  it('keeps Use default command and offers no Try again when the reset write fails', async () => {
    mocks.write.mockRejectedValueOnce(new Error('disk full'))
    render(<Card step={refusedStart('kickoff-1')} />)
    press(resetButton())
    await waitFor(() => expect(mocks.error).toHaveBeenCalled())
    await waitFor(() => expect(resetButton()?.hasAttribute('disabled')).toBe(false))
    expect(tryAgainButton()).toBeNull()
    expect(mocks.rpc).not.toHaveBeenCalled()
  })
})

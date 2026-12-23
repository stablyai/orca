import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'

type Inventory = { ids: readonly TuiAgent[] | null; state: 'pending' | 'successful' | 'failed' }
const { inventory, admit } = vi.hoisted(() => {
  const inventory: { current: Inventory } = { current: { ids: null, state: 'pending' } }
  return { inventory, admit: vi.fn() }
})

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }))
vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => ({ readLocalAgentInventory: () => inventory.current })
  }
}))
vi.mock('./structured-agent-session-host-admission', () => ({
  admitStructuredLaunchOnHost: admit
}))
vi.mock('./structured-agent-session-launch-admission-notices', () => ({
  notifyExplicitChatFailure: vi.fn(),
  notifyHostDeclined: vi.fn(),
  notifyHostUnreachable: vi.fn()
}))
vi.mock(
  '@/lib/workspace/activation/initial-surface/empty-workspace-default-surface-claims',
  () => ({
    holdEmptyWorkspaceDefaultSurfaceForLaunch: () => () => undefined
  })
)
vi.mock('@/runtime/native-chat/host-capabilities/structured-chat-host-permission', () => ({
  readStructuredChatHostPermissionVerdict: vi.fn(async () => ({ kind: 'allowed' as const }))
}))
vi.mock('./new-tab/launch-agent-in-new-tab-host-agents', () => ({
  terminalLaunchOpened: vi.fn(async (terminal: { opened: boolean }) => terminal.opened)
}))

import { beginHostAdmittedStructuredLaunch } from './structured-agent-session-launch-admission'
import { adoptAgentSessionLaunchVerdict } from './routing/agent-session-launch-plan'
import type { AgentSessionLaunchVerdict } from './routing/agent-session-launch-plan'

function launchWithDeclinedHost(planFields: Partial<AgentSessionLaunchVerdict>) {
  const onHostDeclined = vi.fn(async () => ({ opened: true }))
  const openAdmitted = vi.fn(() => null)
  const plan = adoptAgentSessionLaunchVerdict({
    route: 'structured-native-chat',
    requestId: 'req-1',
    agent: 'claude',
    worktreeId: 'wt-1',
    prompt: 'Continue the previous session.',
    ...planFields
  })
  const launch = beginHostAdmittedStructuredLaunch({
    plan,
    hooks: {},
    worktreeId: 'wt-1',
    executionHostId: 'local',
    target: { kind: 'local' },
    openAdmitted,
    onHostDeclined
  })
  return { launch, onHostDeclined, openAdmitted }
}

describe('declined structured chat fallback', () => {
  beforeEach(() => {
    admit.mockReset()
    admit.mockResolvedValue({ kind: 'declined', reason: 'host cannot run chat' })
    inventory.current = { ids: null, state: 'pending' }
  })

  it('preference-derived chat with no confirmed CLI fails without opening a terminal', async () => {
    const { launch, onHostDeclined, openAdmitted } = launchWithDeclinedHost({
      declinedFallbackRequiresDetectedCli: true
    })

    const settled = await launch.settlement

    expect(settled.kind).toBe('failed')
    expect(onHostDeclined).not.toHaveBeenCalled()
    expect(openAdmitted).not.toHaveBeenCalled()
  })

  it('preference-derived chat falls back once inventory confirms the CLI by decline time', async () => {
    inventory.current = { ids: ['claude'], state: 'successful' }
    const { launch, onHostDeclined } = launchWithDeclinedHost({
      declinedFallbackRequiresDetectedCli: true
    })

    const settled = await launch.settlement

    expect(settled.kind).toBe('terminal')
    expect(onHostDeclined).toHaveBeenCalledTimes(1)
  })

  it('explicit chat pick blocks the terminal fallback even with a confirmed CLI', async () => {
    inventory.current = { ids: ['claude'], state: 'successful' }
    const { launch, onHostDeclined } = launchWithDeclinedHost({ requestedSurface: 'chat' })

    const settled = await launch.settlement

    expect(settled.kind).toBe('failed')
    expect(onHostDeclined).not.toHaveBeenCalled()
  })
})

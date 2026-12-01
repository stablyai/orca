// @vitest-environment happy-dom
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { TooltipProvider } from '@/components/ui/tooltip'
import { createCompatibleRuntimeStatusResponse } from '@/runtime/rpc/testing/runtime-compatibility-test-fixture'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import type { AgentCliUpdateHost } from '@/store/slices/runtime-host-updates/agent-cli-updates'
import type { AgentCliUpdate } from '../../../../shared/agent-launch/installation/agent-cli-update'
import type { AgentCliUpdateRun } from '../../../../shared/agent-launch/installation/agent-cli-update-runs'
import { AgentCliUpdateList, agentCliUpdateRows } from '../status-bar/updates/AgentCliUpdateList'
import { AgentCliUpdateToastList } from './AgentCliUpdateToastList'
import {
  agentCliUpdateRowsByKey,
  buildAgentCliUpdateToastItems,
  targetPhase,
  type RunTarget
} from './agent-cli-update-card-run'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: vi.fn() }))
vi.mock('@/runtime/rpc/subscriptions/runtime-rpc-subscribe', () => ({
  subscribeRuntimeRpc: () => new Promise(() => {})
}))

const initial = useAppStore.getState()
afterEach(() => {
  cleanup()
  useAppStore.setState(initial, true)
})

const manual = (installed: string, latest: string): AgentCliUpdate => ({
  agent: 'claude',
  installedVersion: installed,
  latestVersion: latest,
  command: 'npm i -g @anthropic-ai/claude-code',
  runnable: false
})
const failedRun = (extra: Partial<Record<'unknown' | 'blocked', true>>): AgentCliUpdateRun => ({
  phase: 'failed',
  attempt: 1,
  targetVersion: '2.0.0',
  output: '',
  finishedAt: 1,
  ...extra
})

describe('the status list on a host that cannot verify', () => {
  const id = 'legacy'
  const showList = (host: AgentCliUpdateHost): void => {
    const status = createCompatibleRuntimeStatusResponse().result
    status.capabilities = ['agent-cli-update.v1']
    useAppStore.getState().setRuntimeEnvironments([publicRuntimeEnvironment({ id })])
    useAppStore.setState({
      runtimeStatusByEnvironmentId: new Map([[id, { status, checkedAt: 1 }]]),
      agentCliUpdates: new Map([[id, host]])
    })
    render(
      <TooltipProvider>
        <AgentCliUpdateList
          groups={[{ hostKey: id, label: null, rows: agentCliUpdateRows(id, host) }]}
          onUpdate={() => {}}
          onUpdateAll={() => {}}
        />
      </TooltipProvider>
    )
  }
  const copy = () => screen.queryByRole('button', { name: /^Copy/ })

  it('keeps Copy beside a failed Manual update', () => {
    showList({ updates: [manual('1.0.0', '2.0.0')], runs: { claude: failedRun({}) } })

    expect(screen.getByRole('button', { name: /^Failed/ })).toBeTruthy()
    expect(copy()).toBeTruthy()
    expect(screen.getByText('Run in a terminal:')).toBeTruthy()
  })

  it('keeps Not confirmed and its Check beside a newer Manual release, with the caveat', () => {
    showList({
      updates: [manual('2.0.0', '3.0.0')],
      runs: { claude: failedRun({ unknown: true }) }
    })

    expect(screen.getByRole('button', { name: /^Not confirmed/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /^Check/ })).toBeTruthy()
    expect(copy()).toBeTruthy()
    expect(screen.getByText('If no update is still running, run in a terminal:')).toBeTruthy()
  })

  it('withholds the command while a blocked updater may still run', () => {
    showList({
      updates: [manual('1.0.0', '2.0.0')],
      runs: { claude: failedRun({ blocked: true }) }
    })

    expect(copy()).toBeNull()
    expect(screen.queryByText(/run in a terminal/i)).toBeNull()
  })

  it('offers no command when the host no longer reads the CLI', () => {
    showList({ updates: [], runs: { claude: failedRun({ unknown: true }) } })

    expect(screen.getByRole('button', { name: /^Not confirmed/ })).toBeTruthy()
    expect(copy()).toBeNull()
    expect(screen.queryByText(/run in a terminal/i)).toBeNull()
  })
})

describe('the corner card on this computer', () => {
  const showCard = (host: AgentCliUpdateHost): void => {
    useAppStore.setState({ agentCliUpdates: new Map([['', host]]) })
    const target: RunTarget = {
      hostKey: '',
      hostLabel: null,
      agent: 'claude',
      from: '1.0.0',
      to: '2.0.0',
      attempt: 1
    }
    const hosts = useAppStore.getState().agentCliUpdates
    const rows = agentCliUpdateRows('', host)
    const items = buildAgentCliUpdateToastItems(
      [],
      [target],
      [targetPhase(target, hosts, () => true)],
      agentCliUpdateRowsByKey(rows),
      new Map(),
      () => () => {}
    )
    render(
      <TooltipProvider>
        <AgentCliUpdateToastList open items={() => items} />
      </TooltipProvider>
    )
  }

  it('shows Not confirmed beside Copy with the newer release it copies', () => {
    showCard({
      updates: [manual('2.0.0', '3.0.0')],
      runs: { claude: failedRun({ unknown: true }) }
    })

    const row = screen.getByText('Claude Code').parentElement
    expect(row).toBeTruthy()
    const scope = within(row ?? document.body)
    expect(scope.getByText('Not confirmed')).toBeTruthy()
    expect(scope.getByRole('button', { name: /^Copy/ })).toBeTruthy()
    expect(scope.getByText('2.0.0 → 3.0.0')).toBeTruthy()
    expect(scope.queryByText('1.0.0 → 2.0.0')).toBeNull()
  })

  it('withholds Copy for a blocked updater', () => {
    showCard({
      updates: [manual('1.0.0', '2.0.0')],
      runs: { claude: failedRun({ blocked: true }) }
    })

    expect(screen.queryByRole('button', { name: /^Copy/ })).toBeNull()
    expect(screen.getByRole('button', { name: /view error/ })).toBeTruthy()
  })
})

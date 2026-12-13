// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentCliAutoUpdateOptInCard } from '@/components/agent-cli-update/AgentCliAutoUpdateOptInCard'
import {
  AGENT_CLI_UPDATE_CARD_INTERVAL_MS,
  writeAgentCliUpdateCardMemory
} from '@/components/agent-cli-update/agent-cli-update-card-offer'
import { agentCliUpdateRows } from '@/components/status-bar/updates/AgentCliUpdateList'
import { useAppStore } from '@/store/index'
import type { AgentCliUpdateHost } from '@/store/slices/runtime-host-updates/agent-cli-updates'
import type * as cliDef from '../../../../../shared/agent-launch/installation/agent-cli-update'
import type { UpdateStatus } from '../../../../../shared/updater/update-status-types'
import { DONE_HIDE_MS, EXIT_MS } from './SidebarUpdatePill'
import { SidebarUpdatePillGate } from './SidebarUpdatePillGate'
import * as model from './sidebar-update-pill-model'

const init = useAppStore.getState()
const prevApi = window.api
const u = (agent: cliDef.AgentCliUpdateAgent, runnable = true): cliDef.AgentCliUpdate => ({
  agent,
  installedVersion: '1',
  latestVersion: '2',
  command: `${agent} u`,
  runnable
})
const [C, X, K] = [u('claude'), u('codex'), u('kimi', false)]
const IDLE: UpdateStatus = { state: 'idle' }
const AVAIL: UpdateStatus = { state: 'available', version: '1.5.0', changelog: null }
const READY: UpdateStatus = { state: 'downloaded', version: '1.5.0' }
const runC: AgentCliUpdateHost['runs'] = { claude: { phase: 'running' } }
const runX: AgentCliUpdateHost['runs'] = { codex: { phase: 'running' } }
const failC = (at: number): AgentCliUpdateHost['runs'] => ({
  claude: { phase: 'failed', output: 'e', finishedAt: at }
})
const H = (
  updates: cliDef.AgentCliUpdate[],
  runs: AgentCliUpdateHost['runs'] = {},
  updated?: AgentCliUpdateHost['updated']
) => new Map<string, AgentCliUpdateHost>([['', { updates, runs, ...(updated ? { updated } : {}) }]])
const setSt = (p: Partial<typeof init>) => act(() => useAppStore.setState(p))
const err = (o: Partial<Extract<UpdateStatus, { state: 'error' }>>): UpdateStatus => ({
  state: 'error',
  message: 'e',
  ...o
})
const btn = (name: string) => screen.getByRole('button', { name })
const fBtn = (name: string) => screen.findByRole('button', { name })

function chk(
  exp: Record<string, unknown> | null,
  s: UpdateStatus = IDLE,
  hosts: ReadonlyMap<string, AgentCliUpdateHost> = new Map(),
  o: { dis?: string; seen?: string[]; closedAt?: number; web?: boolean } = {}
) {
  const { dis = null, seen = [], closedAt = 0, web = false } = o
  const groups = [...hosts]
    .map(([hk, h]) => ({ hostKey: hk, label: hk || null, rows: agentCliUpdateRows(hk, h) }))
    .filter((g) => g.rows.length > 0)
  const mem = { memory: { closedAt, seen }, seen: new Set(seen) }
  const st = {
    updateStatus: s,
    dismissedUpdateVersion: dis,
    updateUserInitiatedCycle: false,
    agentCliUpdates: hosts
  }
  expect(
    model.selectHasSidebarUpdatePill(!!model.classifyAppKind(s, dis, false, web), hosts, null, {
      mem,
      now: 1e6
    })
  ).toBe(!!exp)
  expect(
    model.deriveSidebarUpdatePillView(st, groups, null, mem, { now: 1e6, isWeb: web })
  ).toEqual(exp ? expect.objectContaining(exp) : null)
}

describe('SidebarUpdatePill', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    cleanup()
    window.localStorage.clear()
    useAppStore.setState(init, true)
    model.resetPillMemoryCache()
    window.api = prevApi
    vi.restoreAllMocks()
  })

  it('derives 220px labels, priority, dismissals, UpdateStatus edge cases, and paired web', () => {
    const fSeen = ['\nclaude\n2', model.cliFailureKey('', 'claude', 1000)]
    const dl = (percent: number, automaticDownload = false): UpdateStatus => ({
      state: 'downloading',
      version: '1.5.0',
      percent,
      automaticDownload
    })
    chk({ label: 'Claude Code' }, IDLE, H([C]))
    chk({ label: 'Kimi Code update', action: null }, IDLE, H([K]))
    chk({ label: '2 CLI updates' }, IDLE, H([C, K]))
    chk({ label: 'Orca ready', title: 'Orca v1.5.0 ready' }, READY)
    chk({ label: 'Downloading 43%' }, dl(42.6))
    chk({ label: 'Preparing…' }, { ...READY, installing: true })
    chk({ phase: 'failed', label: '1 failed' }, READY, H([C], failC(100)))
    chk(null, IDLE, H([C], failC(1000)), { seen: fSeen, closedAt: 9e5 })
    chk({ phase: 'failed' }, IDLE, H([C], failC(2000)), { seen: fSeen, closedAt: 9e5 })
    chk({ canDismiss: false, dismissAppVer: null }, { ...READY, requiredByTeam: true }, undefined, {
      dis: '1.5.0'
    })
    chk({ label: 'Orca update', action: null }, { ...AVAIL, externallyManaged: true })
    chk({ appKind: 'ready-man', action: null }, err({ version: '1.5.0', installOnQuit: true }))
    const block = { reason: 'running-instances' as const, instances: [] }
    chk({ appKind: 'wait', action: null }, err({ installBlock: block }))
    chk(null, err({ version: '1.5.0', installBlock: block }), undefined, { dis: '1.5.0' })
    chk(
      {
        label: 'Codex CLI',
        cliGroups: [
          expect.objectContaining({ rows: [expect.objectContaining({ agent: 'codex' })] })
        ]
      },
      IDLE,
      H([C, X], failC(1000)),
      { seen: fSeen }
    )
    chk(null, dl(33, true))
    chk(null, READY, undefined, { web: true })
    chk({ appKind: null, label: 'Claude Code' }, READY, H([C]), { web: true })
  })

  it('handles idle gate, 1-click Update, local-only Restart, focus-safe done, and persistent dismiss', async () => {
    const getSpy = vi.spyOn(Storage.prototype, 'getItem')
    const { container, unmount } = render(<SidebarUpdatePillGate />)
    const pill = () => container.querySelector('[data-sidebar-update-pill]')
    await act(() => Promise.resolve())
    expect(pill()).toBeNull()
    expect(getSpy).not.toHaveBeenCalled()

    const noop = async () => {}
    const [download, quitAndInstall, checkOnOpen] = [vi.fn(noop), vi.fn(noop), vi.fn(noop)]
    const updater = {
      ...window.api?.updater,
      download,
      quitAndInstall,
      dismissAvailableUpdate: noop,
      dismissNudge: noop
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests stub only updater/ui methods invoked here.
    window.api = {
      ...window.api,
      updater,
      ui: { ...window.api?.ui, set: noop, writeClipboardText: noop }
    } as unknown as typeof window.api
    const runCli = vi.fn(
      async () => (useAppStore.setState({ agentCliUpdates: H([X], runX) }), true)
    )
    setSt({
      updateStatus: AVAIL,
      agentCliUpdates: H([X]),
      checkAgentCliUpdatesOnOpen: checkOnOpen,
      runAgentCliUpdate: runCli
    })
    fireEvent.click(await fBtn('Update'))
    expect(runCli).toHaveBeenCalledWith({ kind: 'local' }, 'codex')
    expect(download).toHaveBeenCalledTimes(1)
    expect(quitAndInstall).not.toHaveBeenCalled()

    setSt({ updateStatus: READY })
    fireEvent.click(btn('Updating…'))
    expect(checkOnOpen).toHaveBeenCalledWith({ kind: 'local' })
    expect((await fBtn('Restart')).hasAttribute('disabled')).toBe(true)
    setSt({ agentCliUpdates: new Map([['r1', { updates: [C], runs: runC }]]) })
    fireEvent.click(btn('Restart'))
    expect(quitAndInstall).toHaveBeenCalledTimes(1)

    setSt({ updateStatus: IDLE, agentCliUpdates: H([X]) })
    vi.useFakeTimers()
    fireEvent.click(btn('Update'))
    setSt({ agentCliUpdates: H([], {}, { codex: true }) })
    fireEvent.focus(btn('Codex CLI updated'))
    act(() => void vi.advanceTimersByTime(DONE_HIDE_MS + 500))
    expect(pill()?.getAttribute('data-phase')).toBe('done')
    fireEvent.blur(btn('Codex CLI updated'), { relatedTarget: document.body })
    act(() => void vi.advanceTimersByTime(DONE_HIDE_MS))
    expect(pill()).not.toBeNull()
    act(() => void vi.advanceTimersByTime(EXIT_MS))
    expect(pill()).toBeNull()
    setSt({ agentCliUpdates: H([C], runC) })
    setSt({ agentCliUpdates: H([], {}, { claude: true }) })
    expect(pill()).toBeNull()

    vi.useRealTimers()
    setSt({ updateStatus: AVAIL, agentCliUpdates: H([X]) })
    fireEvent.click(btn('2 updates'))
    fireEvent.click(await fBtn('Later'))
    expect(window.localStorage.getItem('orca.agentCliUpdateCard.v1')).toContain('codex')
    expect(useAppStore.getState().dismissedUpdateVersion).toBe('1.5.0')
    unmount()
    render(<SidebarUpdatePillGate />)
    expect(document.querySelector('[data-sidebar-update-pill]')).toBeNull()

    const dismissUpdate = vi.fn()
    setSt({ updateStatus: err({ userInitiated: true }), agentCliUpdates: new Map(), dismissUpdate })
    fireEvent.click(await fBtn('Orca failed'))
    expect(screen.queryByRole('button', { name: 'Later' })).toBeNull()
    expect(dismissUpdate).not.toHaveBeenCalled()

    const quitBefore = quitAndInstall.mock.calls.length
    const block = { reason: 'running-instances' as const, instances: [] }
    const linux = {
      kind: 'linux-package-install' as const,
      packageType: 'deb' as const,
      reason: 'manual-install-required' as const,
      version: '1.6.0'
    }
    const nonRestart: [string, UpdateStatus][] = [
      ['Update waiting', err({ version: '1.6.0', retryAction: 'install', installBlock: block })],
      ['Orca v1.6.0 ready', err({ version: '1.6.0', retryAction: 'install', installOnQuit: true })],
      ['Orca v1.6.0 ready', err({ retryAction: 'install', recovery: linux })]
    ]
    for (const [trig, s] of nonRestart) {
      setSt({ updateStatus: s, updateCardCollapsed: true })
      if (!screen.queryByRole('button', { name: 'Details' })) {
        fireEvent.click(btn(trig))
      }
      fireEvent.click(await fBtn('Details'))
      expect(useAppStore.getState().updateCardCollapsed).toBe(false)
    }
    expect(quitAndInstall).toHaveBeenCalledTimes(quitBefore)

    runCli.mockClear()
    setSt({
      updateStatus: err({ version: '1.6.0', retryAction: 'install', userInitiated: true }),
      agentCliUpdates: H([C], failC(3000))
    })
    fireEvent.click(btn('Retry'))
    expect(runCli).toHaveBeenCalledWith({ kind: 'local' }, 'claude')
    expect(quitAndInstall).toHaveBeenCalledTimes(quitBefore)

    runCli.mockClear()
    setSt({
      updateStatus: IDLE,
      agentCliUpdates: H([C, X], {
        ...failC(4000),
        codex: { phase: 'failed', output: 'e', finishedAt: 4000 }
      })
    })
    fireEvent.click(btn('2 failed'))
    fireEvent.click(await fBtn('Update all'))
    expect(runCli).toHaveBeenCalledTimes(2)

    window.localStorage.clear()
    model.resetPillMemoryCache()
    setSt({ updateStatus: IDLE, agentCliUpdates: H([X]) })
    expect(model.selectHasSidebarUpdatePill(false, useAppStore.getState().agentCliUpdates)).toBe(
      true
    )
    act(() => writeAgentCliUpdateCardMemory({ closedAt: Date.now(), seen: ['\ncodex\n2'] }))
    expect(model.selectHasSidebarUpdatePill(false, useAppStore.getState().agentCliUpdates)).toBe(
      false
    )
  })

  it('keeps invitation claims separate from pill cooldowns and wakes without a CLI map change', async () => {
    const hosts = H([C, X])
    setSt({ updateStatus: IDLE, agentCliUpdates: hosts })
    const { container } = render(<SidebarUpdatePillGate />)
    await screen.findByText('2 CLI updates')

    vi.useFakeTimers()
    vi.setSystemTime(200_000_000)
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    const claimPrompt = async () => ({ claimed: true })
    vi.stubGlobal('api', { ...window.api, agentCliAutoUpdate: { claimPrompt } })
    render(<AgentCliAutoUpdateOptInCard />)
    await act(() => Promise.resolve())
    expect(screen.getByText('Auto-update agent CLIs?')).toBeTruthy()
    expect(screen.getByText('2 CLI updates')).toBeTruthy()
    act(() => writeAgentCliUpdateCardMemory({ closedAt: Date.now(), seen: ['\nclaude\n2'] }))
    expect(container.querySelector('[data-sidebar-update-pill]')).toBeNull()
    act(() => void vi.advanceTimersByTime(AGENT_CLI_UPDATE_CARD_INTERVAL_MS - 1))
    expect(container.querySelector('[data-sidebar-update-pill]')).toBeNull()
    act(() => void vi.advanceTimersByTime(1))
    expect(screen.getByText('2 CLI updates')).toBeTruthy()
    expect(useAppStore.getState().agentCliUpdates).toBe(hosts)
  })

  it('refreshes mounted pill on cooldown expiry and Later alongside required Orca update', async () => {
    await import('./SidebarUpdatePill')
    vi.useFakeTimers()
    vi.setSystemTime(new Date(200_000_000))
    writeAgentCliUpdateCardMemory({
      closedAt: Date.now() - AGENT_CLI_UPDATE_CARD_INTERVAL_MS + 1000,
      seen: ['\nclaude\n2']
    })
    setSt({
      updateStatus: AVAIL,
      agentCliUpdates: H([X]),
      checkAgentCliUpdatesOnOpen: async () => {}
    })
    render(<SidebarUpdatePillGate />)
    await act(() => Promise.resolve())
    expect(btn('Orca update')).toBeTruthy()
    act(() => void vi.advanceTimersByTime(1000))
    expect(btn('2 updates')).toBeTruthy()

    vi.useRealTimers()
    window.localStorage.clear()
    model.resetPillMemoryCache()
    setSt({ updateStatus: { ...READY, requiredByTeam: true }, agentCliUpdates: H([X]) })
    fireEvent.click(btn('2 updates'))
    fireEvent.click(await fBtn('Later'))
    expect(btn('Orca v1.5.0 ready')).toBeTruthy()
    expect(btn('Restart')).toBeTruthy()
    fireEvent.click(btn('Orca v1.5.0 ready'))
    expect(screen.queryByRole('button', { name: 'Later' })).toBeNull()
    expect(screen.queryByText('Codex CLI')).toBeNull()
  })
})

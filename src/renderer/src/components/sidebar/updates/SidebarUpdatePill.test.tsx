// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store/index'
import type { AgentCliUpdateHost } from '@/store/slices/runtime-host-updates/agent-cli-updates'
import type * as cliDef from '../../../../../shared/agent-launch/installation/agent-cli-update'
import type { UpdateStatus } from '../../../../../shared/updater/update-status-types'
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
const [C, X] = [u('claude'), u('codex')]
const IDLE: UpdateStatus = { state: 'idle' }
const AVAIL: UpdateStatus = { state: 'available', version: '1.5.0', changelog: null }
const READY: UpdateStatus = { state: 'downloaded', version: '1.5.0' }
const runC: AgentCliUpdateHost['runs'] = { claude: { phase: 'running' } }
const runX: AgentCliUpdateHost['runs'] = { codex: { phase: 'running' } }
const failC = (at: number): AgentCliUpdateHost['runs'] => ({
  claude: { phase: 'failed', output: 'e', finishedAt: at }
})
const H = (updates: cliDef.AgentCliUpdate[], runs: AgentCliUpdateHost['runs'] = {}) =>
  new Map<string, AgentCliUpdateHost>([['', { updates, runs }]])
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
  o: { dis?: string; web?: boolean; localCliBusy?: boolean } = {}
) {
  const { dis = null, web = false, localCliBusy = false } = o
  const st = {
    updateStatus: s,
    dismissedUpdateVersion: dis,
    updateUserInitiatedCycle: false,
    updateSettingsRun: null
  }
  expect(Boolean(model.classifyAppKind(s, dis, false, web))).toBe(!!exp)
  expect(model.deriveSidebarUpdatePillView(st, { isWeb: web, localCliBusy })).toEqual(
    exp ? expect.objectContaining(exp) : null
  )
}

describe('SidebarUpdatePill', () => {
  afterEach(() => {
    cleanup()
    window.localStorage.clear()
    useAppStore.setState(init, true)
    window.api = prevApi
    vi.restoreAllMocks()
  })

  it('derives app update labels, dismissal, edge cases, and paired web', () => {
    const dl = (percent: number, automaticDownload = false): UpdateStatus => ({
      state: 'downloading',
      version: '1.5.0',
      percent,
      automaticDownload
    })
    chk(null, IDLE)
    chk({ label: 'Orca ready', title: 'Orca v1.5.0 ready' }, READY)
    chk({ label: 'Downloading 43%' }, dl(42.6))
    chk({ label: 'Preparing…' }, { ...READY, installing: true })
    chk({ phase: 'failed', label: 'Orca failed' }, err({ userInitiated: true }))
    chk(
      { label: 'Install blocked', action: null },
      err({ userInitiated: true, messageCode: 'teamUpdatePolicy' })
    )
    chk(
      { canDismiss: false, dismissAppVer: null },
      { ...READY, requiredByTeam: true },
      { dis: '1.5.0' }
    )
    chk({ label: 'Orca update', action: null }, { ...AVAIL, externallyManaged: true })
    chk({ appKind: 'ready-man', action: null }, err({ version: '1.5.0', installOnQuit: true }))
    const block = { reason: 'running-instances' as const, instances: [] }
    chk({ appKind: 'wait', action: null }, err({ installBlock: block }))
    chk(null, err({ version: '1.5.0', installBlock: block }), { dis: '1.5.0' })
    chk(null, dl(33, true))
    chk(null, READY, { web: true })
    chk(
      { label: 'Orca ready', action: { kind: 'restart', label: 'Restart', disabled: true } },
      READY,
      { localCliBusy: true }
    )
  })

  it('leaves failures of Settings-started runs to Settings, and only those', () => {
    const fails = (...steps: (UpdateStatus | 'settings' | 'sidebar')[]) => {
      const st = useAppStore.getState()
      for (const step of steps) {
        if (typeof step === 'string') {
          st.setUpdateStartedInSettings(step === 'settings')
        } else {
          st.setUpdateStatus(step)
        }
      }
      const view = model.deriveSidebarUpdatePillView(useAppStore.getState(), { isWeb: false })
      useAppStore.setState(init, true)
      return view?.appKind === 'fail'
    }
    const check: UpdateStatus = { state: 'checking', userInitiated: true }
    const autoCheck: UpdateStatus = { state: 'checking' }
    const dlErr = err({ version: '1.5.0', failurePhase: 'download' })
    const dl: UpdateStatus = { state: 'downloading', version: '1.5.0', percent: 0 }
    expect(fails(check, err({ userInitiated: true }))).toBe(true)
    expect(fails('settings', check, err({ userInitiated: true }))).toBe(false)
    expect(fails(AVAIL, 'settings', dl, dlErr)).toBe(false)
    expect(fails('settings', check, AVAIL, 'sidebar', dl, dlErr)).toBe(true)
    expect(fails('settings', check, AVAIL, 'settings', dl, dlErr, 'sidebar', dl, dlErr)).toBe(true)
    expect(fails('settings', check, AVAIL, dl, dlErr)).toBe(true)
    expect(
      fails('settings', check, err({ userInitiated: true }), autoCheck, AVAIL, dl, dlErr)
    ).toBe(true)
    expect(fails('settings', check, AVAIL, check, err({ userInitiated: true }))).toBe(true)
    expect(fails('settings', check, err({ requiredByTeam: true }))).toBe(true)
  })

  it('never renders a sidebar banner for CLI updates or CLI failures', async () => {
    setSt({
      updateStatus: IDLE,
      agentCliUpdates: H([C, X], { ...failC(1000), codex: { phase: 'running' } })
    })
    const { container } = render(<SidebarUpdatePillGate />)
    await act(() => Promise.resolve())
    expect(container.querySelector('[data-sidebar-update-pill]')).toBeNull()
    expect(screen.queryByText(/failed/i)).toBeNull()
    expect(screen.queryByText(/CLI/i)).toBeNull()
  })

  it('handles app update actions, local CLI restart guard, and persistent dismiss', async () => {
    const noop = async () => {}
    const [download, quitAndInstall] = [vi.fn(noop), vi.fn(noop)]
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

    const { unmount } = render(<SidebarUpdatePillGate />)
    expect(document.querySelector('[data-sidebar-update-pill]')).toBeNull()

    setSt({ updateStatus: AVAIL, agentCliUpdates: H([X], runX) })
    fireEvent.click(await fBtn('Update'))
    expect(download).toHaveBeenCalledTimes(1)
    expect(quitAndInstall).not.toHaveBeenCalled()

    setSt({ updateStatus: READY, agentCliUpdates: H([X], runX) })
    expect((await fBtn('Restart')).hasAttribute('disabled')).toBe(true)
    setSt({ agentCliUpdates: new Map([['r1', { updates: [C], runs: runC }]]) })
    fireEvent.click(btn('Restart'))
    expect(quitAndInstall).toHaveBeenCalledTimes(1)

    setSt({ updateStatus: AVAIL, agentCliUpdates: new Map() })
    fireEvent.click(btn('Orca update'))
    fireEvent.click(await fBtn('Later'))
    expect(useAppStore.getState().dismissedUpdateVersion).toBe('1.5.0')
    unmount()
    render(<SidebarUpdatePillGate />)
    expect(document.querySelector('[data-sidebar-update-pill]')).toBeNull()
  })
})

import { afterEach, expect, it, vi } from 'vitest'
import { PtyStartupIngress } from '#shared/terminal/pty/ingress/pty-startup-ingress'
import { deliverTerminalAgentLaunchPrompt } from '../../rpc/methods/agent-launch/agent-launch-terminal-prompt'
import { OrcaRuntimeService } from '../../orca-runtime'
import {
  _resetHiddenRendererPtyDeliveryGateForTest,
  markHiddenRendererPty
} from '../../../pty/delivery/pty-hidden-delivery-gate'
import { _resetTerminalModelQueryAuthorityForTest } from './terminal-model-query-authority'
import { _resetTerminalViewAttributesForTest } from '../view/terminal-view-attribute-store'
import { IdlePaneSweep } from '../wait/idle-pane-sweep'
import * as windowsProcessTable from '../../../windows/windows-process-table'
import * as windowsConsole from '../../../providers/foreground/windows/console-attached-processes'

afterEach(() => {
  _resetHiddenRendererPtyDeliveryGateForTest()
  _resetTerminalModelQueryAuthorityForTest()
  _resetTerminalViewAttributesForTest()
})

it('delivers a local Windows GJC launch through the Windows launch-console guard, refusing unprovable or replaced panes', async () => {
  const realPlatform = process.platform
  Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
  vi.useFakeTimers({
    toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval']
  })
  vi.setSystemTime(1_500)
  const cases: readonly {
    ptyId: string
    isWsl: boolean | undefined
    rootPid: number
    agentPid: number
  }[] = [
    { ptyId: 'win-gjc-stable', isWsl: false, rootPid: 703, agentPid: 710 },
    { ptyId: 'win-gjc-unprovable', isWsl: undefined, rootPid: 803, agentPid: 810 },
    { ptyId: 'win-gjc-replaced', isWsl: false, rootPid: 903, agentPid: 910 }
  ]
  const rootByPty = new Map(cases.map((c) => [c.ptyId, c.rootPid]))
  const agentByRoot = new Map(cases.map((c) => [c.rootPid, c.agentPid]))
  const runtime = new OrcaRuntimeService()
  const writes = new Map<string, string[]>()
  let replacedAgent = false
  const rows = vi
    .spyOn(windowsProcessTable, 'readWindowsProcessTableFresh')
    .mockImplementation(async () =>
      cases.flatMap(({ ptyId, rootPid, agentPid }) => [
        {
          pid: rootPid,
          ppid: 650,
          name: 'powershell.exe',
          command: 'powershell.exe',
          creationTimeMs: 1_000
        },
        {
          pid: agentPid,
          ppid: rootPid,
          name: 'bun.exe',
          command:
            'bun.exe C:\\npm\\node_modules\\@gajae-code\\coding-agent\\bin\\gjc.js --mpreset fixture',
          creationTimeMs: ptyId === 'win-gjc-replaced' && replacedAgent ? 2_500 : 2_000
        }
      ])
    )
  const attached = vi
    .spyOn(windowsConsole, 'readWindowsConsoleAttachedProcessIds')
    .mockImplementation(async (rootPid) => {
      const agentPid = agentByRoot.get(rootPid)
      return agentPid ? new Set([rootPid, agentPid]) : null
    })
  runtime.parts.ptyHost.setPtyController({
    write: (id, data, inputKind) => {
      writes.get(id)?.push(data)
      runtime.parts.records.terminalRunFacts.recordInput(id, inputKind, data)
      if (id === 'win-gjc-replaced' && data.includes('GJC Windows fixture')) {
        replacedAgent = true
      }
      return true
    },
    kill: () => true,
    getForegroundProcess: async () => 'gjc.exe',
    listProcesses: async (_hostId, filter) =>
      (filter?.ptyIds ?? []).map((id) => ({
        id,
        incarnationId: 'inc-1',
        rootProcessId: rootByPty.get(id) ?? 0,
        cwd: '',
        title: ''
      })),
    getSize: () => ({ cols: 100, rows: 30 })
  })
  const { records, registry, ingestion } = runtime.parts
  const registered = new Map<string, PromiseWithResolvers<void>>()
  const realAdd = records.terminalWaiters.add.bind(records.terminalWaiters)
  const add = vi.spyOn(records.terminalWaiters, 'add').mockImplementation((waiter) => {
    realAdd(waiter)
    if (waiter.gjcLaunch) {
      registered.get(waiter.ptyId)?.resolve()
    }
  })
  const sweeps: Promise<void>[] = []
  const realSweep = IdlePaneSweep.prototype.run
  const sweep = vi.spyOn(IdlePaneSweep.prototype, 'run').mockImplementation(function (
    this: IdlePaneSweep
  ) {
    const done = realSweep.call(this)
    sweeps.push(done)
    return done
  })
  const advance = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms)
    await Promise.all(sweeps.splice(0))
  }
  const emptyFrame =
    '\u2502 > Type your message... Alt+Enter: Queue (busy) \u00b7 Shift+Tab: Thinking \u00b7 Ctrl+L: Model \u00b7 C\u2026 \u2502\r\n\u2570\u2500\u256f\x1b[1A\x1b[5G\x1b[?25l'
  const results = new Map<string, boolean>()
  const fixtures = cases.map(({ ptyId, isWsl }) => {
    writes.set(ptyId, [])
    registered.set(ptyId, Promise.withResolvers<void>())
    markHiddenRendererPty(ptyId)
    registry.registerPty(ptyId, 'fixture-worktree', null, undefined, isWsl)
    const pty = records.ptysById.get(ptyId)!
    pty.launchAgent = 'gajae-code'
    records.terminalIdentity.setPtyIncarnationId(pty, 'inc-1')
    records.issuePtyHandle(pty)
    const handle = [...records.handles.keys()].at(-1)!
    const ingress = new PtyStartupIngress({
      resolveHostColors: () => ({ foreground: '#aabbcc', background: '#112233' }),
      write: (data) => writes.get(ptyId)?.push(data),
      onEmission: ({ data, rawStartSeq, rawEndSeq, transformed, consumedColorQuery }) => {
        ingestion.onPtyData(
          ptyId,
          data,
          Date.now(),
          rawEndSeq - rawStartSeq,
          transformed,
          consumedColorQuery
        )
      }
    })
    ingress.accept('\x1b[?2004l')
    const result = deliverTerminalAgentLaunchPrompt({
      runtime,
      handle,
      agent: 'gajae-code',
      freshLaunch: true,
      terminalCreation: { handle, ptyId, incarnationId: 'inc-1' },
      text: 'GJC Windows fixture'
    }).then((delivered) => results.set(ptyId, delivered))
    return { ptyId, ingress, result }
  })
  try {
    await Promise.all(
      fixtures.map(({ ptyId }) => runtime.parts.screens.serializeMainTerminalBuffer(ptyId))
    )
    await advance(7_200)
    for (const { ingress } of fixtures) {
      ingress.accept(`\x1b[?2004h\x1b]0;GJC: w\x07${emptyFrame}`)
    }
    await Promise.all(
      fixtures.map(({ ptyId }) => runtime.parts.screens.serializeMainTerminalBuffer(ptyId))
    )
    await advance(800)
    await Promise.all(fixtures.map(({ ptyId }) => registered.get(ptyId)!.promise))
    for (let step = 0; step < 30; step++) {
      await advance(2_000)
    }
    await Promise.all(fixtures.map(({ result }) => result))

    expect(results.get('win-gjc-stable')).toBe(true)
    expect(results.get('win-gjc-unprovable')).toBe(false)
    expect(results.get('win-gjc-replaced')).toBe(false)
    expect(
      writes.get('win-gjc-stable')?.filter((d) => d.includes('GJC Windows fixture') || d === '\r')
    ).toEqual(['\x1b[200~GJC Windows fixture\x1b[201~', '\r'])
    expect(
      writes
        .get('win-gjc-unprovable')
        ?.filter((d) => d.includes('GJC Windows fixture') || d === '\r')
    ).toEqual([])
    expect(
      writes.get('win-gjc-replaced')?.filter((d) => d.includes('GJC Windows fixture') || d === '\r')
    ).toEqual(['\x1b[200~GJC Windows fixture\x1b[201~'])
  } finally {
    for (const { ptyId, ingress } of fixtures) {
      ingress.drainAndClose()
      runtime.parts.exits.onPtyExit(ptyId, 0)
    }
    await Promise.all(fixtures.map(({ result }) => result))
    sweep.mockRestore()
    add.mockRestore()
    rows.mockRestore()
    attached.mockRestore()
    Object.defineProperty(process, 'platform', { configurable: true, value: realPlatform })
    vi.useRealTimers()
  }
})

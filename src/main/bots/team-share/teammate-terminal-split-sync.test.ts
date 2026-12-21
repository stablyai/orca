// A pane split inside a teammate's terminal reaches every device on that list live, as a paired
// server's does: one made from the owner's teammate view shows on the teammate's own client, and theirs
// in the view. Through the real dispatcher, runtime, record store and view channel; the host's PTY
// daemon is the only stand-in.
import { afterEach, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { chatTabCommandsSettled } from '../../runtime/terminal/layout/session-layout-apply.test-fixture'
import {
  answerTeammateViewCall,
  openTeammateViewStream,
  setTeammateViewHost
} from '../../ipc/runtime-environments/teammate-view/teammate-view-channel'
import { RpcDispatcher } from '../../runtime/rpc/dispatcher'
import { DEFAULT_RPC_DISPATCH_CONFIG } from '../../runtime/rpc/methods/eager-rpc-method-registry'
import { createSessionTabsTabDeltaDecoder } from '../../../shared/remote-runtime/session-graph/session-tabs-tab-delta'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { personWorkspaceKey } from '../../../shared/workspace/identity/person-workspace-key'
import { rig, settleTeammateRig, TEAMMATE } from './teammate-tabs.test-support'
import { openTerminal, startTerminalsOnTheHost, type Rig } from './teammate-terminals.test-support'
import { withTeamSharingOn } from './team-sharing-switch.test-fixture'

withTeamSharingOn()

afterEach(async () => {
  setTeammateViewHost(null)
  await settleTeammateRig()
})

const Frame = z.looseObject({ type: z.string(), tabs: z.array(z.looseObject({})).optional() })
const Pane = z.looseObject({
  parentTabId: z.string().optional(),
  parentLayout: z.looseObject({ root: z.looseObject({ type: z.string() }) }).optional()
})

/** The owner's teammate view: its calls and its live tab frames, as the window's view channel opens them. */
function viewOn(r: Rig) {
  setTeammateViewHost({
    runtime: r.runtime,
    dispatcher: new RpcDispatcher({ runtime: r.runtime, ...DEFAULT_RPC_DISPATCH_CONFIG })
  })
  const K = personWorkspaceKey({ folderWorkspaceId: r.home.slice('folder:'.length), ...TEAMMATE })
  const selector = `teammate-view:${K}`
  const call = async (method: string, params: unknown) => {
    const answer = await answerTeammateViewCall({ selector, method, params }, true)
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true })
  }
  const frames: unknown[] = []
  const tabDelta = createSessionTabsTabDeltaDecoder()
  const stream = openTeammateViewStream(
    selector,
    true,
    {
      id: 'view-tabs',
      method: 'session.tabs.subscribe',
      params: { worktree: `id:${K}` },
      clientCapabilities: ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES
    },
    {
      response: (response) => {
        const decoded = response.ok ? tabDelta.decode(response.result) : null
        const frame = decoded?.ok ? Frame.parse(decoded.result) : null
        if (frame?.type === 'snapshot' || frame?.type === 'updated') {
          frames.push(frame)
        }
      },
      binary: () => {},
      ended: () => {}
    }
  )
  return { call, frames, close: () => stream?.close() }
}

/** Whether a device's latest frame shows the terminal tab split in two. */
const showsSplit = (frames: readonly unknown[], parentTabId: string): boolean =>
  (Frame.parse(frames.at(-1)).tabs ?? [])
    .map((tab) => Pane.parse(tab))
    .some((tab) => tab.parentTabId === parentTabId && tab.parentLayout?.root.type === 'split')

it.each(['owner view', 'teammate client'] as const)(
  'shows a pane split made from the %s on the other device, live',
  async (from) => {
    const r = await rig()
    startTerminalsOnTheHost(r)
    await openTerminal(r, 'owner-desk')
    const mates = await openTerminal(r, 'mate-desk')
    await chatTabCommandsSettled()
    const view = viewOn(r)
    try {
      const matesFrames: unknown[] = await r.subscribe('mate-desk')
      await vi.waitFor(() => expect(view.frames.length).toBeGreaterThan(0))
      const [parentTabId] = mates.id.split('::')
      const ownersBefore = JSON.stringify(await r.list('owner-desk', `id:${r.home}`))
      expect(showsSplit(matesFrames, parentTabId!)).toBe(false)
      expect(showsSplit(view.frames, parentTabId!)).toBe(false)

      const split = { terminal: mates.terminal, direction: 'horizontal' }
      await (from === 'owner view'
        ? view.call('terminal.split', split)
        : r.call('mate-desk', 'terminal.split', split))
      await chatTabCommandsSettled()

      await vi.waitFor(() => expect(showsSplit(matesFrames, parentTabId!)).toBe(true))
      await vi.waitFor(() => expect(showsSplit(view.frames, parentTabId!)).toBe(true))
      expect(JSON.stringify(await r.list('owner-desk', `id:${r.home}`))).toBe(ownersBefore)
    } finally {
      view.close()
    }
  }
)

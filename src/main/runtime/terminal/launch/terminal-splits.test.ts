// Window-owned splits must forward caller env even when no image-viewer capability is reported (#44920 regression).
import { describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { RpcDispatcher } from '../../rpc/dispatcher'
import { TERMINAL_LIFECYCLE_METHODS } from '../../rpc/methods/terminal/terminal-lifecycle-methods'
import { TERMINAL_IMAGE_VIEWER_CAPABILITY } from '../../../../shared/terminal/images/terminal-image-viewer-capability'
import type { RuntimeNotifier } from '../../client/events/runtime-notifier-contract'

const WORKTREE_ID = 'repo-1::/workspace'
const TAB_ID = 'tab-window-owned'
const SOURCE_LEAF_ID = '11111111-1111-4111-8111-111111111111'

type SplitCall = Parameters<RuntimeNotifier['splitTerminal']>

async function setupWindowOwnedSplit() {
  const runtime = new OrcaRuntimeService()
  const dispatcher = new RpcDispatcher({ runtime, methods: TERMINAL_LIFECYCLE_METHODS })
  runtime.parts.graph.attachWindow(1)
  const leaves: {
    tabId: string
    worktreeId: string
    leafId: string
    paneRuntimeId: number
    ptyId: string | null
  }[] = [
    {
      tabId: TAB_ID,
      worktreeId: WORKTREE_ID,
      leafId: SOURCE_LEAF_ID,
      paneRuntimeId: 1,
      ptyId: null
    }
  ]
  const tabs = [
    {
      tabId: TAB_ID,
      worktreeId: WORKTREE_ID,
      title: 'bash',
      activeLeafId: SOURCE_LEAF_ID,
      layout: null
    }
  ]
  await runtime.parts.graph.syncWindowGraph(1, { tabs: [...tabs], leaves: [...leaves] })
  const listed = await runtime.parts.queries.listTerminals()
  const sourceHandle = listed.terminals.find((t) => t.leafId === SOURCE_LEAF_ID)?.handle
  if (!sourceHandle) {
    throw new Error('expected handle for window-owned source leaf')
  }

  const splitCalls: SplitCall[] = []
  runtime.setNotifier({
    worktreesChanged: vi.fn(),
    reposChanged: vi.fn(),
    activateWorktree: vi.fn(),
    createTerminal: vi.fn(),
    splitTerminal: (tabId, paneRuntimeId, opts) => {
      splitCalls.push([tabId, paneRuntimeId, opts])
      if (opts.newLeafId) {
        leaves.push({
          tabId,
          worktreeId: opts.worktreeId,
          leafId: opts.newLeafId,
          paneRuntimeId: leaves.length + 1,
          ptyId: `pty-split-${leaves.length + 1}`
        })
        void runtime.parts.graph.syncWindowGraph(1, { tabs: [...tabs], leaves: [...leaves] })
      }
    },
    renameTerminal: vi.fn(),
    focusTerminal: vi.fn(),
    closeTerminal: vi.fn(),
    terminalFitOverrideChanged: vi.fn(),
    terminalDriverChanged: vi.fn()
  })

  return { dispatcher, sourceHandle, splitCalls }
}

describe('TerminalSplits window-owned split env relay', () => {
  it('forwards caller env for local callers without adding image viewer env, and preserves remote viewer env', async () => {
    const { dispatcher, sourceHandle, splitCalls } = await setupWindowOwnedSplit()

    const localWithEnv = await dispatcher.dispatch(
      {
        id: 'split-local-env',
        authToken: '',
        method: 'terminal.split',
        params: {
          terminal: sourceHandle,
          direction: 'horizontal',
          env: { CUSTOM_SPLIT_VAR: 'from-local-caller' }
        }
      },
      { caller: { kind: 'local-cli' } }
    )
    expect(localWithEnv.ok).toBe(true)
    expect(splitCalls[0]?.[2].env).toEqual({ CUSTOM_SPLIT_VAR: 'from-local-caller' })

    const localWithoutEnv = await dispatcher.dispatch(
      {
        id: 'split-local-no-env',
        authToken: '',
        method: 'terminal.split',
        params: {
          terminal: sourceHandle,
          direction: 'vertical'
        }
      },
      { caller: { kind: 'local-cli' } }
    )
    expect(localWithoutEnv.ok).toBe(true)
    expect(splitCalls[1]?.[2].env).toBeUndefined()

    const remoteWithEnv = await dispatcher.dispatch(
      {
        id: 'split-remote-env',
        authToken: '',
        method: 'terminal.split',
        params: {
          terminal: sourceHandle,
          direction: 'horizontal',
          env: { CUSTOM_SPLIT_VAR: 'from-remote-caller' }
        }
      },
      {
        caller: { kind: 'paired-device', deviceId: 'desk-b' },
        pairedDeviceId: 'desk-b',
        clientKind: 'runtime',
        clientCapabilities: [TERMINAL_IMAGE_VIEWER_CAPABILITY]
      }
    )
    expect(remoteWithEnv.ok).toBe(true)
    expect(splitCalls[2]?.[2].env).toEqual({
      CUSTOM_SPLIT_VAR: 'from-remote-caller',
      ORCA_TERMINAL_IMAGE_VIEWER: '1',
      PI_CLIPBOARD_OSC52: '1',
      ORCA_REMOTE_VIEWER_CLIPBOARD: '1'
    })
  })
})

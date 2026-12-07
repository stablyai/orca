import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TerminalClientFocusRequestEvent } from '../../../../../shared/terminal/client-focus/terminal-client-focus-protocol'
import { Store } from '../../../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore
} from '../../../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { getTerminalClientFocusRegistry } from '../../../terminal/focus/terminal-client-focus-registry'
import { RpcDispatcher } from '../../dispatcher'
import { TERMINAL_FOCUS_METHODS } from './terminal-focus-methods'

describe('TERMINAL_FOCUS_METHODS', () => {
  let root: string

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'orca-terminal-focus-methods-'))
  })

  afterEach(async () => {
    await closeTestStores()
    rmSync(root, { recursive: true, force: true })
  })

  it('rejects workspace-scoped bot-share callers on terminal.focus --on-client while keeping caller-local focus', async () => {
    const store = createSqliteTestStore(Store, { dataFile: join(root, 'orca-data.json') })
    const runtime = new OrcaRuntimeService(store)
    const resolveTerminalFocusTarget = vi
      .spyOn(runtime, 'resolveTerminalFocusTarget')
      .mockReturnValue({
        handle: 'term_shared_1',
        worktreeId: 'wt-1',
        tabId: 'tab-1',
        leafId: 'leaf-1'
      })
    vi.spyOn(runtime, 'focusTerminal').mockResolvedValue({
      handle: 'term_shared_1',
      worktreeId: 'wt-1',
      tabId: 'tab-1',
      navigated: false
    })

    const dispatcher = new RpcDispatcher({ runtime, methods: TERMINAL_FOCUS_METHODS })
    const botShareCaller = {
      clientKind: 'runtime' as const,
      callerScope: {
        kind: 'bot-share' as const,
        botId: 'bot-1',
        accountId: 'acct-mate',
        workspaceTier: true as const
      }
    }

    const rejected = await dispatcher.dispatch(
      {
        id: 'focus-on-client',
        authToken: 'fixture',
        method: 'terminal.focus',
        params: { terminal: 'term_shared_1', onClient: 'owner-laptop' }
      },
      botShareCaller
    )
    expect(rejected).toMatchObject({ ok: false, error: { code: 'forbidden' } })
    expect(resolveTerminalFocusTarget).not.toHaveBeenCalled()

    const allowed = await dispatcher.dispatch(
      {
        id: 'focus-local',
        authToken: 'fixture',
        method: 'terminal.focus',
        params: { terminal: 'term_shared_1' }
      },
      botShareCaller
    )
    expect(allowed).toMatchObject({
      ok: true,
      result: {
        focus: {
          handle: 'term_shared_1',
          worktreeId: 'wt-1',
          tabId: 'tab-1',
          navigated: false
        }
      }
    })
  })

  it('carries server identity for non-local executionHostId during terminal.reveal --on-client', async () => {
    const store = createSqliteTestStore(Store, { dataFile: join(root, 'orca-data.json') })
    const runtime = new OrcaRuntimeService(store)
    const registry = getTerminalClientFocusRegistry(runtime)
    const received: TerminalClientFocusRequestEvent[] = []
    registry.register({
      pairedDeviceId: 'phone-1',
      pairedDeviceName: 'iPhone',
      clientKind: 'mobile',
      emit: (event) => {
        received.push(event)
        queueMicrotask(() => {
          registry.settle(
            { pairedDeviceId: 'phone-1' },
            { requestId: event.requestId, navigated: true }
          )
        })
      }
    })

    const dispatcher = new RpcDispatcher({ runtime, methods: TERMINAL_FOCUS_METHODS })
    const response = await dispatcher.dispatch({
      id: 'reveal-on-client',
      authToken: 'fixture',
      method: 'terminal.reveal',
      params: {
        worktreeId: 'wt-remote',
        tabId: 'tab-remote',
        leafId: 'leaf-remote',
        executionHostId: 'runtime:env-build',
        terminal: 'term_build_1',
        onClient: 'iPhone'
      }
    })

    expect(received).toHaveLength(1)
    expect(received[0]!.target).toMatchObject({
      handle: 'term_build_1',
      worktreeId: 'wt-remote',
      tabId: 'tab-remote',
      leafId: 'leaf-remote',
      environmentId: 'env-build'
    })
    expect(response).toMatchObject({
      ok: true,
      result: {
        reveal: {
          worktreeId: 'wt-remote',
          tabId: 'tab-remote',
          leafId: 'leaf-remote',
          executionHostId: 'runtime:env-build',
          navigated: true,
          client: 'iPhone'
        }
      }
    })
  })
})

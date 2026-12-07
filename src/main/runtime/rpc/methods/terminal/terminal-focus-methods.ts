import { defineMethod, notShared } from '../../core'
import { defineLayoutWriteMethod } from '../../layout-write-method'
import {
  navigationTargetsHost,
  resolveRuntimeNavigationTarget
} from '../../../../../shared/remote-runtime/session-graph/runtime-navigation'
import {
  TerminalFocus,
  TerminalReveal
} from '../../../../../shared/rpc-contract/terminal/terminal-handle-params'
import {
  TERMINAL_CLIENT_FOCUS_CLIENT_CAPABILITY,
  TerminalClientFocusResultParams
} from '../../../../../shared/terminal/client-focus/terminal-client-focus-protocol'
import { getTerminalClientFocusRegistry } from '../../../terminal/focus/terminal-client-focus-registry'

export const TERMINAL_FOCUS_METHODS = [
  defineLayoutWriteMethod({
    name: 'terminal.focus',
    ...notShared('workspace'),
    params: TerminalFocus,
    handler: async (params, { runtime, clientKind }) => {
      if (params.onClient) {
        if (clientKind === 'mobile') {
          throw Object.assign(
            new Error('terminal.focus with onClient is not available to mobile callers.'),
            { code: 'forbidden' }
          )
        }
        const target = runtime.resolveTerminalFocusTarget(params.terminal)
        const outcome = await getTerminalClientFocusRegistry(runtime).requestFocus(
          runtime,
          params.onClient,
          target
        )
        return {
          focus: {
            handle: target.handle,
            tabId: target.tabId,
            worktreeId: target.worktreeId,
            navigated: outcome.navigated,
            client: outcome.client
          }
        }
      }
      return {
        focus: await runtime.focusTerminal(params.terminal, {
          navigateHost: navigationTargetsHost(
            resolveRuntimeNavigationTarget({ navigation: params.navigation, clientKind })
          )
        })
      }
    }
  }),
  defineMethod({
    name: 'terminal.clientFocus.result',
    ...notShared('workspace'),
    params: TerminalClientFocusResultParams,
    handler: (params, { runtime, pairedDeviceId, clientCapabilities }) => {
      if (
        !pairedDeviceId ||
        !clientCapabilities?.includes(TERMINAL_CLIENT_FOCUS_CLIENT_CAPABILITY)
      ) {
        return { accepted: false }
      }
      return {
        accepted: getTerminalClientFocusRegistry(runtime).settle({ pairedDeviceId }, params)
      }
    }
  }),
  defineLayoutWriteMethod({
    // Keep reveal separate from host-side focus: only the desktop showing a remote pane can reveal it (#24688).
    name: 'terminal.reveal',
    ...notShared('workspace'),
    params: TerminalReveal,
    handler: async (params, { runtime, clientKind }) => {
      // Local callers may move this window; paired callers need explicit host-navigation intent through focus.
      if (clientKind !== undefined) {
        throw Object.assign(
          new Error('terminal.reveal is available only to callers on this machine.'),
          { code: 'forbidden' }
        )
      }
      if (params.onClient) {
        const outcome = await getTerminalClientFocusRegistry(runtime).requestFocus(
          runtime,
          params.onClient,
          {
            handle: params.terminal ?? '',
            worktreeId: params.worktreeId,
            tabId: params.tabId,
            leafId: params.leafId ?? null,
            ...(params.targetRuntimeId ? { targetRuntimeId: params.targetRuntimeId } : {}),
            ...(params.environmentName ? { environmentName: params.environmentName } : {}),
            ...(params.environmentId ? { environmentId: params.environmentId } : {})
          }
        )
        return {
          reveal: {
            worktreeId: params.worktreeId,
            tabId: params.tabId,
            leafId: params.leafId ?? null,
            executionHostId: params.executionHostId ?? null,
            navigated: outcome.navigated,
            client: outcome.client
          }
        }
      }
      return {
        reveal: await runtime.revealTerminalPane({
          worktreeId: params.worktreeId,
          tabId: params.tabId,
          leafId: params.leafId ?? null,
          executionHostId: params.executionHostId ?? null
        })
      }
    }
  })
]

import { defineMethod, notShared } from '../../core'
import { defineLayoutWriteMethod } from '../../layout-write-method'
import { getAppEnvironment } from '../../../../../shared/app-lifecycle/app-environment'
import { parseExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { listEnvironments } from '../../../../../shared/remote-runtime/host-store/runtime-environment-store'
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
    handler: async (params, { runtime, clientKind, callerScope }) => {
      if (params.onClient) {
        if (clientKind === 'mobile') {
          throw Object.assign(
            new Error('terminal.focus with onClient is not available to mobile callers.'),
            { code: 'forbidden' }
          )
        }
        if (callerScope?.kind === 'bot-share') {
          throw Object.assign(
            new Error('terminal.focus with onClient is not available to shared bot callers.'),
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
        const parsedExecutionHost = params.executionHostId
          ? parseExecutionHostId(params.executionHostId)
          : null
        let environmentId = params.environmentId
        let environmentName = params.environmentName
        let targetRuntimeId = params.targetRuntimeId
        if (!environmentId && parsedExecutionHost && parsedExecutionHost.kind !== 'local') {
          environmentId =
            parsedExecutionHost.kind === 'runtime'
              ? parsedExecutionHost.environmentId
              : parsedExecutionHost.id
        }
        if (parsedExecutionHost?.kind === 'runtime' && (!targetRuntimeId || !environmentName)) {
          try {
            const environments = await listEnvironments(getAppEnvironment().getPath('userData'))
            const matched = environments.find(
              (environment) => environment.id === parsedExecutionHost.environmentId
            )
            if (matched) {
              targetRuntimeId ??= matched.runtimeId ?? undefined
              environmentName ??= matched.name
            }
          } catch {
            // Fall back to carrying environmentId alone when the environment store is unavailable.
          }
        }
        const outcome = await getTerminalClientFocusRegistry(runtime).requestFocus(
          runtime,
          params.onClient,
          {
            handle: params.terminal ?? '',
            worktreeId: params.worktreeId,
            tabId: params.tabId,
            leafId: params.leafId ?? null,
            ...(targetRuntimeId ? { targetRuntimeId } : {}),
            ...(environmentName ? { environmentName } : {}),
            ...(environmentId ? { environmentId } : {})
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

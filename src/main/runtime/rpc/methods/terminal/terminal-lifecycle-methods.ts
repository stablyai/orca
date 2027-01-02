import { TERMINAL_AGENT_TEAMS_METHODS } from './terminal-agent-teams-methods'
import { splitFocuses } from '../../../../bots/team-share/teammate-rules'
import {
  windowTabCreateReply,
  windowTabStartOptions
} from '../../../terminal/launch/window-tab-start-inputs'
import { bindTerminalToCallingWorker } from '../../../orchestration/workers/lifecycle/worker-created-terminal-owner'
import { terminalCreateFeatureRequirement } from '../../startup/agent-launch-feature-requirement'
import { terminalImageViewerSupported } from '../../../terminal/launch/terminal-image-viewer-env'
import { colorDeviceOf } from '../../../terminal/view/terminal-view-attribute-store'
import { TERMINAL_WORKSPACE_STOP_METHODS } from './terminal-workspace-stop-methods'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '#shared/sidebar-list/feed/sidebar-inputs-switch'
import { waitForSetupTerminal } from '../agent-launch/agent-launch-worktree-creation'
import { notShared, defineMethod, type RpcContext } from '../../core'
import type { AgentTerminalTarget } from '../workspaces/agent-start-stopped-distro'
import { defineLayoutWriteMethod } from '../../layout-write-method'
import {
  navigationTargetsHost,
  resolveRuntimeNavigationTarget
} from '#shared/remote-runtime/session-graph/runtime-navigation'
import { withTerminalCloseAttribution } from '../../terminal/terminal-close-attribution'
import {
  TerminalCreateParams,
  TerminalFocus,
  TerminalHandle,
  TerminalReveal,
  TerminalWait
} from '#shared/rpc-contract/terminal/terminal-unary-params'
import { TerminalSplit } from '#shared/rpc-contract/terminal/terminal-split-params'
import { TerminalResizeForClient } from '#shared/rpc-contract/terminal/terminal-stream-params'

export const TERMINAL_LIFECYCLE_METHODS = [
  defineMethod({
    name: 'terminal.wait',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: TerminalWait,
    handler: async (params, { runtime, signal }) => ({
      wait: await runtime.parts.input.waitForTerminal(params.terminal, {
        condition: params.for,
        timeoutMs: params.timeoutMs,
        signal
      })
    })
  }),
  defineMethod({
    name: 'terminal.waitForSetup',
    ...notShared('workspace'),
    callers: {
      phone: 'execution-host',
      teammate: { class: 'scoped', hostWindow: 'none', member: false }
    },
    params: TerminalHandle,
    handler: async ({ terminal }, { runtime }) => {
      // A finished Setup consumed its token; waiting again would last until the shell exits.
      if (runtime.parts.workers.isSetupTerminalRunning(terminal)) {
        await waitForSetupTerminal(runtime.parts.workspaceCreation, terminal)
      }
      return { settled: true as const }
    }
  }),
  defineLayoutWriteMethod({
    name: 'terminal.create',
    requires: terminalCreateFeatureRequirement,
    ...notShared('workspace'),
    callers: {
      phone: 'execution-host',
      teammate: { class: 'scoped', hostWindow: 'none', homeTabs: 'ownWorkspace' }
    },
    params: TerminalCreateParams,
    handler: async (params, context) => {
      const { runtime, pairedDeviceId, clientId, clientKind } = context
      // Paired viewers create in the background; only caller-local session-tab navigation may select it, never the host renderer.
      const pairedViewer = clientKind !== undefined
      const focus = pairedViewer ? false : params.focus === true
      const activate = pairedViewer ? false : params.activate === true
      const focusedOnViewer = pairedViewer && params.presentation === 'focused'
      const presentation = focusedOnViewer ? 'background' : params.presentation
      // The window's own new tab, which main starts; refused as a pane-named split is.
      if (params.windowTab) {
        // Only transport-proven local IPC owns these host tabs; paired viewers create tabs on their own hosts.
        if (
          context.caller?.kind !== 'desktop' ||
          !params.worktree?.startsWith('id:') ||
          !params.tabId ||
          !params.leafId
        ) {
          throw new Error('host_not_owned')
        }
        const started = runtime.parts.launches.startWindowTabTerminal(
          params.worktree.slice('id:'.length),
          { tabId: params.tabId, leafId: params.leafId },
          {
            command: params.command,
            checkResume: 'command',
            ...(params.cwd ? { cwd: params.cwd } : {}),
            ...(params.shell ? { shellOverride: params.shell } : {}),
            startupCommandDelivery: params.startupCommandDelivery,
            env: params.env,
            envToDelete: params.envToDelete,
            ...(params.launchConfig ? { launchConfig: params.launchConfig } : {}),
            ...(params.resumeProviderSession
              ? { resumeProviderSession: params.resumeProviderSession }
              : {}),
            ...(params.launchToken ? { launchToken: params.launchToken } : {}),
            ...(params.launchAgent ? { launchAgent: params.launchAgent } : {}),
            ...(params.trustWorktreeId ? { trustWorktreeId: params.trustWorktreeId } : {}),
            ...windowTabStartOptions(params),
            terminalImageViewerSupported: terminalImageViewerSupported(context)
          }
        )
        // One call writes the tab and starts it: its refusal or failed start answers with a frame.
        return windowTabCreateReply(started)
      }
      const byAgent = await admitAgentTerminal(context, { worktree: params.worktree })
      // A person's CLI command or a window's create is the user's act. An agent's is not, so a
      // `--shell` in a stopped distro holds too.
      const userAct = byAgent ? {} : { wslUserAct: true as const }
      // A teammate's create in their own Home runs there, in their own workspace.
      const holder = await runtime.parts.tabs.callerTabLists.holderOf(
        params.worktree,
        context.callerScope
      )
      const terminal = await runtime.parts.launches.dedupeTerminalCreate(
        pairedDeviceId ?? clientId ?? 'local',
        params.worktree,
        params.clientMutationId,
        params.reconcileExisting === true,
        async (canonicalWorktreeSelector, preAllocatedHandle) => {
          return runtime.parts.launches.createTerminal(canonicalWorktreeSelector, {
            checkResume:
              clientKind === 'runtime' && params.resumeOrigin === 'saved' ? 'saved' : 'command',
            ...userAct,
            command: params.command,
            terminalImageViewerSupported: terminalImageViewerSupported(context),
            ...(params.shell ? { shellOverride: params.shell } : {}),
            startupCommandDelivery: params.startupCommandDelivery,
            env: params.env,
            envToDelete: params.envToDelete,
            ...(params.launchConfig ? { launchConfig: params.launchConfig } : {}),
            ...(params.resumeProviderSession
              ? { resumeProviderSession: params.resumeProviderSession }
              : {}),
            ...(params.resumeOrigin ? { resumeOrigin: params.resumeOrigin } : {}),
            ...(params.launchToken ? { launchToken: params.launchToken } : {}),
            ...(params.launchAgent ? { launchAgent: params.launchAgent } : {}),
            ...(params.trustWorktreeId ? { trustWorktreeId: params.trustWorktreeId } : {}),
            ...(params.terminalKittyKeyboardProtocol === true
              ? { terminalKittyKeyboardProtocol: true }
              : {}),
            ...(params.terminalColorQueryReplies
              ? {
                  terminalColorQueryReplies: params.terminalColorQueryReplies,
                  terminalViewAttributes: params.terminalViewAttributes,
                  colorDevice: colorDeviceOf(context)
                }
              : {}),
            // As terminal rename: the name is stored trimmed, a blank one means the automatic title.
            title: params.title?.trim() || undefined,
            focus,
            activate,
            presentation,
            ...(focusedOnViewer ? { saveTitle: true as const } : {}),
            tabId: params.tabId,
            leafId: params.leafId,
            ...(params.callerPaneKey ? { callerPaneKey: params.callerPaneKey } : {}),
            ...(params.spawnIntent ? { spawnIntent: params.spawnIntent } : {}),
            // A paired window starts its mounted panes here, activation spawns included, and can't tell them apart.
            ...(clientKind === 'runtime' ? { reopensPane: true as const } : {}),
            ...(preAllocatedHandle ? { preAllocatedHandle } : {}),
            ...(holder ? { holder } : {})
          })
        },
        userAct
      )
      // Switch point. A CLI start is work in the workspace; a window or phone tab is a person opening one.
      if (
        ORCA_SIDEBAR_INPUTS_IS_MAIN &&
        context.caller?.kind === 'local-cli' &&
        !terminal.isReattach
      ) {
        runtime.parts.sidebar.sidebarFacts?.sortStamps.noteTerminalStarted(
          terminal.worktreeId,
          terminal.executionHostId
        )
      }
      if (!terminal.isReattach) {
        bindCreatedTerminal(runtime, context, terminal.handle, params.keepOpen === true)
      }
      const publicTerminal = { ...terminal }
      delete publicTerminal.savedStartupCwd
      return { terminal: publicTerminal }
    }
  }),
  defineLayoutWriteMethod({
    name: 'terminal.split',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'namedTerminal' } },
    params: TerminalSplit,
    handler: async (params, context) => {
      const { runtime, caller } = context
      const viewerSupported = terminalImageViewerSupported(context)
      const viewer =
        viewerSupported === undefined ? {} : { terminalImageViewerSupported: viewerSupported }
      if (params.pane && !params.terminal) {
        return {
          split: await runtime.parts.launches.splitTerminalPane(params.pane, {
            direction: params.direction ?? 'horizontal',
            equalize: params.equalize,
            newLeafId: params.newLeafId,
            cwd: params.cwd,
            ...(params.inheritCwd ? { inheritCwd: params.inheritCwd } : {}),
            initialSize: params.initialSize,
            command: params.command,
            env: params.env,
            ...viewer,
            // The window's split shows why its start failed, as its own spawn did.
            keepPaneOnStartFailure: true,
            wslUserAct: true
          })
        }
      }
      // The schema requires a handle when no pane is named.
      const source = params.terminal ?? ''
      // A retry starts nothing; it waits for the split it names.
      const byAgent = !params.retrySplit && (await admitAgentTerminal(context, { split: source }))
      const split = await runtime.parts.launches.splitTerminal(source, {
        direction: params.direction,
        command: params.command,
        env: params.env,
        ...viewer,
        equalize: params.equalize,
        telemetrySource: params.telemetrySource,
        retrySplit: params.retrySplit,
        ...(caller?.kind === 'local-cli' && !params.retrySplit
          ? { notifyEqualizedSplit: true }
          : {}),
        ...(caller?.kind === 'local-cli' ||
        !splitFocuses(runtime.parts.tabs.callerTabLists, context.callerScope, params)
          ? { activate: false }
          : {}),
        ...(byAgent ? {} : { wslUserAct: true })
      })
      bindCreatedTerminal(runtime, context, split.handle, params.keepOpen === true)
      return { split }
    }
  }),
  ...TERMINAL_WORKSPACE_STOP_METHODS,
  defineMethod({
    name: 'terminal.resizeForClient',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: TerminalResizeForClient,
    handler: async (params, { runtime, pairedDeviceId }) => {
      // Reject stale handles before resize can reach the wrong PTY (#7718).
      const leaf = runtime.parts.records.resolveLiveLeafForHandle(params.terminal)
      if (!leaf?.ptyId) {
        throw new Error('no_connected_pty')
      }
      const result = await runtime.parts.views.resizeForClient(
        leaf.ptyId,
        params.mode,
        pairedDeviceId ?? params.clientId,
        params.mode === 'mobile-fit' ? params.cols : undefined,
        params.mode === 'mobile-fit' ? params.rows : undefined
      )
      return {
        terminal: {
          handle: params.terminal,
          ...result
        }
      }
    }
  }),
  defineLayoutWriteMethod({
    name: 'terminal.focus',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: TerminalFocus,
    handler: async (params, { runtime, clientKind }) => ({
      focus: await runtime.parts.queries.terminalFocus.focus(params.terminal, {
        navigateHost: navigationTargetsHost(
          resolveRuntimeNavigationTarget({ navigation: params.navigation, clientKind })
        )
      })
    })
  }),
  defineLayoutWriteMethod({
    // Keep reveal separate from host-side focus: only the desktop showing a remote pane can reveal it (#24688).
    name: 'terminal.reveal',
    ...notShared('workspace'),
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'always' } },
    params: TerminalReveal,
    handler: async (params, { runtime, clientKind, signal }) => {
      // Local callers may move this window; paired callers need explicit host-navigation intent through focus.
      if (clientKind !== undefined) {
        throw Object.assign(
          new Error('terminal.reveal is available only to callers on this machine.'),
          { code: 'forbidden' }
        )
      }
      return {
        reveal: await runtime.parts.queries.terminalFocus.revealPane(
          {
            worktreeId: params.worktreeId,
            tabId: params.tabId,
            leafId: params.leafId ?? null,
            executionHostId: params.executionHostId ?? null
          },
          signal ? { signal } : undefined
        )
      }
    }
  }),
  defineLayoutWriteMethod({
    name: 'terminal.close',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: TerminalHandle,
    handler: async (params, context) => ({
      close: await withTerminalCloseAttribution(
        'terminal.close',
        context,
        'terminal',
        params.terminal,
        () => context.runtime.parts.tabClose.closeTerminal(params.terminal)
      )
    })
  }),
  defineLayoutWriteMethod({
    name: 'terminal.closeTab',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: { class: 'scoped', hostWindow: 'none' } },
    params: TerminalHandle,
    handler: async (params, context) => ({
      close: await withTerminalCloseAttribution(
        'terminal.closeTab',
        context,
        'terminal-tab',
        params.terminal,
        () => context.runtime.parts.tabClose.closeTerminalTab(params.terminal)
      )
    })
  }),
  ...TERMINAL_AGENT_TEAMS_METHODS
]

/** Refuses an agent's terminal in a stopped WSL distro; else whether an agent asked for it. */
async function admitAgentTerminal(
  context: RpcContext,
  target: AgentTerminalTarget
): Promise<boolean> {
  if (process.platform !== 'win32' || !context.orchestrationCompatibilityEvidence) {
    return false
  }
  // Loaded here: the terminal methods' chunk must not require the orchestration database's.
  const [{ isAgentCommand }, { refuseTerminalInStoppedDistro }] = await Promise.all([
    import('../../callers/agent-command'),
    import('../workspaces/agent-start-stopped-distro')
  ])
  if (!(await isAgentCommand(context))) {
    return false
  }
  await refuseTerminalInStoppedDistro(context.runtime, target)
  return true
}

// Binding is best effort: a terminal that could not be bound still opens, as it always has.
function bindCreatedTerminal(...args: Parameters<typeof bindTerminalToCallingWorker>): void {
  try {
    bindTerminalToCallingWorker(...args)
  } catch (error) {
    console.warn('[terminal] could not bind a worker-created terminal', args[2], error)
  }
}

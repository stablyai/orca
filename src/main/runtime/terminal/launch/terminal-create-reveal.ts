import type { TerminalCreateOptions } from './terminal-create-options'
import type { RuntimeTerminalCreate } from '../../../../shared/terminal/runtime/runtime-terminal-create-contract'
import { createTerminalRevealWarning, ownerSurfacing } from './terminal-presentation'
import type { RuntimeNotifier } from '../../client/events/runtime-notifier-contract'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import type { RuntimeTerminalPresentation } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'

function terminalRevealViewerOptions(
  opts: Pick<TerminalCreateOptions, 'surfaceOwner' | 'agentLaunchViewer'>
) {
  return {
    ...ownerSurfacing(opts.surfaceOwner !== false),
    ...(opts.agentLaunchViewer ? { agentLaunchViewer: opts.agentLaunchViewer() } : {})
  }
}

export function revealCreatedTerminal(args: {
  notifier: Pick<RuntimeNotifier, 'revealTerminalSession' | 'rememberLaunchRecipe'> | null
  workspace: Pick<TerminalWorkspaceLaunchScope, 'id' | 'path'>
  ptyId: string
  handle: string
  cwd: string
  launchOpts: TerminalCreateOptions
  effectiveLaunchConfig: TerminalCreateOptions['launchConfig']
  launchToken: string | undefined
  /** An adopted pane already ran; its recipe and spent launch token must not be re-registered. */
  adoptedStablePane: boolean
  presentation: RuntimeTerminalPresentation | undefined
  opts: TerminalCreateOptions
  tabId: string
  leafId: string
}):
  | Pick<RuntimeTerminalCreate, 'surface' | 'warning'>
  | Promise<Pick<RuntimeTerminalCreate, 'surface' | 'warning'>> {
  const {
    notifier,
    workspace,
    ptyId,
    handle,
    cwd,
    launchOpts,
    effectiveLaunchConfig,
    launchToken,
    adoptedStablePane,
    presentation,
    opts,
    tabId,
    leafId
  } = args
  const rememberLaunchRecipe = (): void => {
    if (effectiveLaunchConfig && !adoptedStablePane) {
      notifier?.rememberLaunchRecipe(
        {
          tabId,
          leafId,
          launchConfig: effectiveLaunchConfig,
          ...(launchToken ? { launchToken } : {}),
          ...(launchOpts.launchAgent ? { launchAgent: launchOpts.launchAgent } : {})
        },
        workspace.id
      )
    }
  }
  // Why: main's layout already holds the tab, so a background create needs no window reveal (#40721).
  const background = presentation === 'background'
  if (!background && notifier) {
    return (async () => {
      try {
        await notifier.revealTerminalSession(workspace.id, {
          ptyId,
          title: launchOpts.title ?? null,
          ...(cwd !== workspace.path ? { cwd } : {}),
          ...(effectiveLaunchConfig ? { launchConfig: effectiveLaunchConfig } : {}),
          ...(launchToken ? { launchToken } : {}),
          ...(launchOpts.launchAgent ? { launchAgent: launchOpts.launchAgent } : {}),
          ...(launchOpts.viewMode ? { viewMode: launchOpts.viewMode } : {}),
          ...(!adoptedStablePane && launchOpts.targetGroupId
            ? { targetGroupId: launchOpts.targetGroupId }
            : {}),
          ...(!adoptedStablePane && launchOpts.afterTabId
            ? { afterTabId: launchOpts.afterTabId }
            : {}),
          activate: presentation === 'focused',
          ...(presentation ? { presentation } : {}),
          ...terminalRevealViewerOptions(opts),
          tabId,
          leafId
        })
        return { surface: 'visible' as const }
      } catch (err) {
        console.warn(`[terminal-create] failed to create inactive tab for ${ptyId}:`, err)
        rememberLaunchRecipe()
        return {
          surface: 'background' as const,
          warning: background ? undefined : createTerminalRevealWarning(handle, err)
        }
      }
    })()
  }
  rememberLaunchRecipe()
  // Why: no window reveal ran (a caller-named or adopted background pane, or no notifier); only an explicit focus request goes unmet.
  return {
    surface: 'background',
    warning: presentation === 'focused' ? createTerminalRevealWarning(handle) : undefined
  }
}

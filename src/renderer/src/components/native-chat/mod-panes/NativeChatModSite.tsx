import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode
} from 'react'
import type {
  AgentSessionModPaneOperation,
  AgentSessionModSite
} from '../../../../../shared/agent-session/mod-panes/agent-session-mod-panes'
import { cn } from '@/lib/class-names'
import { ModSiteEngineContext, NativeChatModPaneTree } from './NativeChatModPaneTree'
import { readModSiteTree } from '../../../../../shared/agent-session/mod-panes/tree/mod-pane-tree'
import { pressModHotkey } from './native-chat-mod-hotkey'
import { NativeChatModSitesContext } from './native-chat-mod-panes-context'
import type { ModSiteAnswer } from './mod-site-store'
import type { ModPaneAct } from './NativeChatModPaneFields'
import { ModClientHostContext } from './clients/mod-client-host-context'

type SiteProps = Record<string, unknown>

// A desktop surface's cell, which mods size their pictures by.
export const MOD_SITE_CELL_WIDTH = 8
const CELLS: React.CSSProperties &
  Record<'--mod-pane-cell-width' | '--mod-pane-cell-height', string> = {
  '--mod-pane-cell-width': `${MOD_SITE_CELL_WIDTH}px`,
  '--mod-pane-cell-height': '16px'
}
const DEFAULT_COLUMNS = 100
const ROWS = 24
const noSubscription = (): (() => void) => () => {}

function useModSiteAnswer(
  { component, instanceId }: AgentSessionModSite,
  props: SiteProps | null,
  columns: number
): ModSiteAnswer | null {
  const store = useContext(NativeChatModSitesContext)
  const reads = store !== null && props !== null
  const subscribe = useCallback(
    (listener: () => void) =>
      reads ? store.subscribe({ component, instanceId }, listener) : noSubscription(),
    [component, instanceId, reads, store]
  )
  const answer = useSyncExternalStore(subscribe, () =>
    reads ? store.answerOf({ component, instanceId }) : null
  )
  useEffect(() => {
    if (store !== null && props !== null) {
      store.request({ component, instanceId, props, columns, rows: ROWS })
    }
  }, [columns, component, instanceId, props, store])
  return answer
}

/**
 * One place in the chat a Claude Code mod may draw (`ui.render`). `children` draws Orca's own from
 * the props, which a mod may have rewritten; it stands alone until a mod draws here, and goes where
 * the mod put it when one does. Null `props` offers the site to no mod. Memoize `props`.
 */
export function NativeChatModSite({
  component,
  instanceId,
  props,
  columns = DEFAULT_COLUMNS,
  className,
  children
}: AgentSessionModSite & {
  props: SiteProps | null
  columns?: number
  className?: string
  children: (props: SiteProps | null) => ReactNode
}): React.JSX.Element {
  const answer = useModSiteAnswer({ component, instanceId }, props, columns)
  const send = useContext(NativeChatModSitesContext)?.act
  const tree = useMemo(() => (answer === null ? null : readModSiteTree(answer.tree)), [answer])
  const act = useCallback<ModPaneAct>(
    (operation: AgentSessionModPaneOperation) =>
      send
        ? send(
            operation.action === 'input' || operation.action === 'select'
              ? { ...operation, component }
              : operation
          )
        : Promise.resolve({ status: 'not-running' }),
    [component, send]
  )
  const clientHost = useMemo(
    () =>
      send && answer ? { component, instanceId, hashes: answer.clientModules, act: send } : null,
    [answer, component, instanceId, send]
  )
  const own = children(answer?.props ?? props)
  // A tree with nothing Orca can draw leaves Orca's own in place.
  if (tree === null || tree.kind === 'engine') {
    return <>{own}</>
  }
  return (
    <ModSiteEngineContext value={own}>
      <div
        data-native-chat-mod-site={component}
        // Typing in a mod's field stays there rather than moving to the composer.
        data-native-chat-typing-redirect-ignore="true"
        // A mod paints inside its own site, never over Orca's UI around it.
        className={cn(
          'relative isolate min-w-0 overflow-clip [overflow-clip-margin:8px]',
          className
        )}
        style={CELLS}
        onKeyDown={pressModHotkey}
      >
        <ModClientHostContext value={clientHost}>
          <NativeChatModPaneTree tree={tree} paneId={instanceId} act={act} />
        </ModClientHostContext>
      </div>
    </ModSiteEngineContext>
  )
}

/** The words a mod left a message with: Orca's own unless it rewrote them. */
export function modSiteText(props: SiteProps | null, own: string): string {
  return typeof props?.text === 'string' ? props.text : own
}

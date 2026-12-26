import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type ReactNode
} from 'react'
import type { StyleProp, ViewStyle } from 'react-native'
import type { AgentSessionModSite } from '../../../../../src/shared/agent-session/mod-panes/agent-session-mod-panes'
import { readModSiteTree } from '../../../../../src/shared/agent-session/mod-panes/tree/mod-pane-tree'
import { MobileModColumnsContext, MobileModSitesContext } from './mobile-mod-contexts'
import type { MobileModAct, MobileModSiteAnswer, MobileModSiteStore } from './mobile-mod-site-store'

export type ModSiteProps = Record<string, unknown>

const SITE_ROWS = 24

type HeldAnswer = AgentSessionModSite & {
  store: MobileModSiteStore
  answer: MobileModSiteAnswer | null
}

// State rather than useSyncExternalStore: a chat without mods holds no subscription per row.
function useModSiteAnswer(
  store: MobileModSiteStore | null,
  { component, instanceId }: AgentSessionModSite,
  props: ModSiteProps | null,
  columns: number
): MobileModSiteAnswer | null {
  const reading = props === null ? null : store
  const [held, setHeld] = useState<HeldAnswer | null>(
    () =>
      reading && {
        store: reading,
        component,
        instanceId,
        answer: reading.answerOf({ component, instanceId })
      }
  )
  useLayoutEffect(() => {
    if (!reading) {
      return undefined
    }
    const read = (): void => {
      const answer = reading.answerOf({ component, instanceId })
      setHeld((current) =>
        current?.store === reading &&
        current.component === component &&
        current.instanceId === instanceId &&
        current.answer === answer
          ? current
          : { store: reading, component, instanceId, answer }
      )
    }
    const stop = reading.subscribe({ component, instanceId }, read)
    read()
    return stop
  }, [component, instanceId, reading])
  useEffect(() => {
    if (reading && props) {
      reading.request({ component, instanceId, props, columns, rows: SITE_ROWS })
    }
  }, [columns, component, instanceId, props, reading])
  return reading &&
    held?.store === reading &&
    held.component === component &&
    held.instanceId === instanceId
    ? held.answer
    : null
}

/** One place in the chat a Claude Code mod may draw. `children` draws the app's own, given the
 *  props a mod rewrote (null when none did); it stands alone, with nothing around it, until a mod draws here.
 *  Null `props` offers the site to no mod. Memoize `props`. */
export function MobileModSite({
  component,
  instanceId,
  props,
  columns,
  style,
  children
}: AgentSessionModSite & {
  props: ModSiteProps | null
  columns?: number
  style?: StyleProp<ViewStyle>
  children?: (rewritten: ModSiteProps | null) => ReactNode
}): React.JSX.Element {
  const sites = useContext(MobileModSitesContext)
  const store = sites?.store ?? null
  const rowColumns = useContext(MobileModColumnsContext)
  const answer = useModSiteAnswer(store, { component, instanceId }, props, columns ?? rowColumns)
  const tree = useMemo(() => (answer === null ? null : readModSiteTree(answer.tree)), [answer])
  const act = useCallback<MobileModAct>(
    (operation) =>
      store
        ? store.act(
            operation.action === 'input' || operation.action === 'select'
              ? { ...operation, component }
              : operation
          )
        : Promise.resolve({ status: 'not-running' }),
    [component, store]
  )
  const own = children?.(answer?.props ?? null) ?? null
  // A tree with nothing the phone can draw leaves the app's own in place.
  if (!sites || tree === null || tree.kind === 'engine') {
    return <>{own}</>
  }
  return (
    <sites.Drawing
      component={component}
      instanceId={instanceId}
      tree={tree}
      act={act}
      own={own}
      style={style}
    />
  )
}

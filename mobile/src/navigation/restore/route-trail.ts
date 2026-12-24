import { BridgeRouteTrailSchema } from '../../mobile-web-shell/bridge/protocol/bridge-init-route'
import { screenHref } from './launch-place'

// Drawn by the session beneath it, so a new document can only show that session.
const BOT_ITEMS_ROUTE = '[hostId]/items/[worktreeId]'

/** The page's stack as hrefs that reopen each screen. Undefined when it can't be one: a gap would send Back to the wrong screen. */
export function trailOf(
  routes: readonly Readonly<{ name: string; params?: object }>[]
): string[] | undefined {
  return BridgeRouteTrailSchema.safeParse(
    routes.filter((route) => route.name !== BOT_ITEMS_ROUTE).map(screenHref)
  ).data
}

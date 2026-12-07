import type { HttpLinkActionDestinations } from '@/lib/browser/navigation/http-link-destinations'
import type { TerminalLinkActionContext } from '../terminal-link-action-request'

// Under Ask, a localhost link that can open in Orca opens there on a plain click instead of asking.
export function localhostLinkActionContext(deps: {
  linkActionContext?: TerminalLinkActionContext | null
  actionDestinations?: HttpLinkActionDestinations
}): TerminalLinkActionContext | null | undefined {
  const context = deps.linkActionContext
  return context?.rememberMode === 'ask' &&
    context.httpPlainClickBehavior === 'actions' &&
    deps.actionDestinations?.plainClick
    ? { ...context, httpPlainClickBehavior: 'open', rememberMode: 'open' }
    : context
}

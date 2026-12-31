import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { getClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import * as routes from '../../../runtime/agent-session/launch/structured-agent-account-route'

export function claudeChatAccount(record: AgentSessionRecord) {
  if (record.provider !== 'claude' || !routes.manualAccountMovesEnabled('claude')) {
    return
  }
  const router = getClaudeProfileRouter()
  const pick = router?.hostSelection().hostPick
  if (!router || !pick?.keep || pick.by !== 'person' || !record.providerHandleChain.length) {
    return
  }
  const route = routes.structuredAgentAccountRoute(record, {
    provider: 'claude',
    executionHostId: LOCAL_EXECUTION_HOST_ID,
    hostCredentials: true,
    live: false,
    selectedId: pick.id,
    hostPick: pick,
    autoSwitch: false,
    availability: {
      get(id) {
        const row = id === null ? null : router.savedAccount(id)
        if (row === undefined || row?.managedAuthRuntime === 'wsl') {
          return 'removed'
        }
        return row?.signedOutAt === undefined ? 'available' : 'unavailable'
      }
    }
  })
  if (!('accountId' in route) || route.accountId === undefined) {
    return
  }
  const { accountId } = route
  const reason = route.kind === 'unavailable' ? route.reason : undefined
  const current = () => {
    const next = getClaudeProfileRouter() === router && router.hostSelection().hostPick
    return !!next && next.id === pick.id && next.by === 'person' && !!next.keep
  }
  const home = () =>
    accountId === null || router.coveredBySystemDefault(accountId)
      ? router.systemDefaultHome()
      : router.accountHome(accountId)
  return { accountId, current, home, reason, selected: pick.id === accountId, router }
}

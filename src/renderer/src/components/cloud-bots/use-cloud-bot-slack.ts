// Cloud Slack setup, live: the bot's apps per workspace, the caller's Slack grant, Slack's install
// link and the bot's channel routes. A grant is always made through the cloud route (never the
// host's): app creation refuses a grant stored only by a host, as `forbidden`/`grant_expired`, and
// that sends the user back to paste a token.
import { useRef, useState } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import type { RouteView } from '../../../../shared/cloud-bots/cloud-bots-wire'
import type {
  CloudBotsFailure,
  CloudBotsValue
} from '../../../../shared/cloud-bots-ipc/cloud-bots-ipc-contract'
import { cloudBotsCall, cloudBotsFailureCopy, newCloudBotsRequestId } from './cloud-bots-call'
import { newCloudBotRouteId, slackRouteBody, slackRouteOf } from './cloud-bot-slack'
import { useCloudBotActionRunner } from './use-cloud-bot-run-actions'
import { useCloudBotsQuery, type CloudBotsQuery } from './use-cloud-bots-query'

/** While an install link is out, the apps are re-read until Slack reports the install. */
const PENDING_INSTALL_POLL_MS = 4_000

export type CloudBotSlackConnect = {
  open: boolean
  /** The workspace whose grant Slack no longer honors, when app creation said so. */
  reconnectTeamId: string | null
  error: string | null
  busy: boolean
}

export type CloudBotSlackScope = { teamId: string; appId: string; channelIds: string[] }

export type CloudBotSlack = {
  apps: CloudBotsQuery<CloudBotsValue<'listSlackApps'>>
  /** Hidden: this connector has no Cloud Slack setup yet, or Slack isn't set up on it. */
  unavailable: boolean
  connect: CloudBotSlackConnect
  openConnect: () => void
  closeConnect: () => void
  /** The pasted configuration refresh token; trimmed here too, and never kept. */
  submitToken: (token: string) => void
  install: (teamId: string) => void
  saveChannels: (scope: CloudBotSlackScope) => Promise<boolean>
  stopListening: (teamId: string) => void
  pending: ReadonlySet<string>
}

const CLOSED: CloudBotSlackConnect = {
  open: false,
  reconnectTeamId: null,
  error: null,
  busy: false
}

/** A Slack install link from the server opens only on Slack. */
export function isSlackInstallUrl(url: string): boolean {
  try {
    const { protocol, hostname } = new URL(url)
    return protocol === 'https:' && (hostname === 'slack.com' || hostname.endsWith('.slack.com'))
  } catch {
    return false
  }
}

function grantFailureCopy(failure: CloudBotsFailure): string {
  if (failure.code === 'invalid_request' && failure.reason === 'grant_expired') {
    return translate(
      'cloudBots.slack.tokenRefused',
      'Slack refused that token. Generate a new one and paste it.'
    )
  }
  return cloudBotsFailureCopy(failure, translate)
}

export function useCloudBotSlack({
  botId,
  routes,
  reloadBot
}: {
  botId: string
  routes: readonly RouteView[]
  reloadBot: () => void
}): CloudBotSlack {
  const apps = useCloudBotsQuery('listSlackApps', { botId }, (value) =>
    value.apps.some((app) => !app.installed && app.expiresAt !== null)
      ? PENDING_INSTALL_POLL_MS
      : undefined
  )
  const runner = useCloudBotActionRunner(apps.reload)
  const [connect, setConnect] = useState<CloudBotSlackConnect>(CLOSED)
  // A new route's id, minted once per workspace: a retried save upserts the same route.
  const mintedRouteIds = useRef(new Map<string, string>())
  const unavailable =
    apps.state === 'error' &&
    (apps.failure.code === 'not_found' ||
      (apps.failure.code === 'unavailable' && !apps.failure.retryable))

  /** `inDialog`: right after a paste, so a failure shows in the dialog rather than as a toast. */
  const install = (teamId: string, inDialog = false): void => {
    void runner
      .run(
        `slackApp:${teamId}`,
        'createSlackApp',
        (requestId) => ({ botId, body: { v: 1, requestId, teamId } }),
        { quiet: true }
      )
      .then((result) => {
        if (result.ok) {
          if (isSlackInstallUrl(result.value.installUrl)) {
            openAppHttpLink(result.value.installUrl, { destination: 'system' })
          }
          setConnect(CLOSED)
        } else if (result.error.code === 'forbidden' && result.error.reason === 'grant_expired') {
          setConnect({ ...CLOSED, open: true, reconnectTeamId: teamId })
        } else if (inDialog) {
          const error = cloudBotsFailureCopy(result.error, translate)
          setConnect((previous) => ({ ...previous, busy: false, error }))
        } else {
          toast.error(cloudBotsFailureCopy(result.error, translate))
        }
      })
  }

  const submitToken = (token: string): void => {
    const refreshToken = token.trim()
    if (!refreshToken || connect.busy) {
      return
    }
    setConnect((previous) => ({ ...previous, busy: true, error: null }))
    // A fresh id per paste: each token is a new request, and a refused one is never replayed.
    void cloudBotsCall('createSlackGrant', {
      body: { v: 1, requestId: newCloudBotsRequestId(), refreshToken }
    }).then((result) => {
      if (result.ok) {
        install(result.value.teamId, true)
      } else {
        const error = grantFailureCopy(result.error)
        setConnect((previous) => ({ ...previous, busy: false, error }))
      }
    })
  }

  const putSlackRoute = async (
    scope: CloudBotSlackScope,
    state: 'enabled' | 'disabled'
  ): Promise<boolean> => {
    const existing = slackRouteOf(routes, scope.teamId)
    let routeId = existing?.routeId ?? mintedRouteIds.current.get(scope.teamId)
    if (!routeId) {
      routeId = newCloudBotRouteId()
      mintedRouteIds.current.set(scope.teamId, routeId)
    }
    const id = routeId
    const result = await runner.run(`slackRoute:${scope.teamId}`, 'putRoute', (requestId) => ({
      botId,
      routeId: id,
      body: slackRouteBody(existing, scope, requestId, state)
    }))
    if (result.ok) {
      reloadBot()
    }
    return result.ok
  }

  return {
    apps,
    unavailable,
    connect,
    openConnect: () => setConnect({ ...CLOSED, open: true }),
    closeConnect: () => setConnect(CLOSED),
    submitToken,
    install: (teamId) => install(teamId),
    saveChannels: (scope) => putSlackRoute(scope, 'enabled'),
    stopListening: (teamId) => {
      const existing = slackRouteOf(routes, teamId)
      if (existing) {
        void putSlackRoute(existing, 'disabled')
      }
    },
    pending: runner.pending
  }
}

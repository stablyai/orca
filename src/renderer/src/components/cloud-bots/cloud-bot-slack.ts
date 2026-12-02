// Cloud Slack setup, pure parts: the bot's Slack route per workspace and the PUT that saves it.
// Routes are upserted under a client-minted `cbo_` id (DESIGN "Cloud Slack setup routes").
import type * as z from 'zod'
import type { PutRouteRequest, RouteView } from '../../../../shared/cloud-bots/cloud-bots-wire'

export type CloudBotSlackRoute = {
  routeId: string
  teamId: string
  appId: string
  channelIds: string[]
  enabled: boolean
  /** Kept as the server has it, so a channel edit never resets the bot's event choices. */
  eventPolicy: Record<string, 'react' | 'context' | 'ignore'>
  conversationMode: 'thread' | 'new' | 'single'
}

type Disposition = CloudBotSlackRoute['eventPolicy'][string]
type Mode = CloudBotSlackRoute['conversationMode']

/** A new Slack route reacts when the bot is mentioned and reads the rest of the channel as context. */
export const DEFAULT_SLACK_EVENT_POLICY: Readonly<Record<string, Disposition>> =
  Object.fromEntries<Disposition>([
    ['mention', 'react'],
    ['message', 'context']
  ])

function isDisposition(value: string): value is Disposition {
  return value === 'react' || value === 'context' || value === 'ignore'
}

function isMode(value: string): value is Mode {
  return value === 'thread' || value === 'new' || value === 'single'
}

function stringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) {
    return null
  }
  const strings = value.filter((item): item is string => typeof item === 'string')
  return strings.length === value.length ? strings : null
}

/** The bot's Slack route in that workspace, or null; a route of another shape is left alone. */
export function slackRouteOf(
  routes: readonly RouteView[],
  teamId: string
): CloudBotSlackRoute | null {
  for (const route of routes) {
    const { scope } = route
    const channelIds = stringArray(scope.channelIds)
    if (
      route.source !== 'slack' ||
      scope.teamId !== teamId ||
      typeof scope.appId !== 'string' ||
      !channelIds
    ) {
      continue
    }
    const eventPolicy: CloudBotSlackRoute['eventPolicy'] = {}
    for (const [kind, disposition] of Object.entries(route.eventPolicy)) {
      if (isDisposition(disposition)) {
        eventPolicy[kind] = disposition
      }
    }
    return {
      routeId: route.routeId,
      teamId,
      appId: scope.appId,
      channelIds,
      enabled: route.state === 'enabled',
      eventPolicy,
      conversationMode: isMode(route.conversationMode) ? route.conversationMode : 'thread'
    }
  }
  return null
}

/** `cbo_` plus 24 lowercase hex, the wire's RouteId. */
export function newCloudBotRouteId(): string {
  const bytes = new Uint8Array(12)
  crypto.getRandomValues(bytes)
  return `cbo_${Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')}`
}

/** The PUT that listens in these channels; an existing route keeps its events and mode. */
export function slackRouteBody(
  existing: CloudBotSlackRoute | null,
  scope: { teamId: string; appId: string; channelIds: readonly string[] },
  requestId: string,
  state: 'enabled' | 'disabled' = 'enabled'
): z.input<typeof PutRouteRequest> {
  return {
    v: 1,
    requestId,
    scope: {
      source: 'slack',
      teamId: scope.teamId,
      appId: scope.appId,
      channelIds: [...scope.channelIds]
    },
    eventPolicy:
      existing && Object.keys(existing.eventPolicy).length > 0
        ? existing.eventPolicy
        : { ...DEFAULT_SLACK_EVENT_POLICY },
    conversationMode: existing?.conversationMode ?? 'thread',
    state
  }
}

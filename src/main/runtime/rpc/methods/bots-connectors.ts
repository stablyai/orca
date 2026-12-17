// `orca bot connectors`: what a bot can use where, read live on this computer and from Orca Cloud.
import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import {
  botConnectorServices,
  type BotConnectorsView
} from '../../../../shared/bots/bot-connectors-view'
import { BotConnectors } from '../../../../shared/rpc-contract/bots-look-around-params'
import { readGhSignIn } from '../../../bots/bot-local-sign-ins'
import { readDingTalkCliStatus } from '../../../bots/bot-dingtalk-cli'
import { orcaSignInServer } from '../../../bots/orca-sign-in-server'
import { resolveGoogleConnect } from '../../../google/google-connect-slot'
import { readGoogleDefaultAccount } from '../../../google/google-credential-store'
import { botOfSession } from '../../../bots/bot-session-tabs'
import { defineMethod, InvalidArgumentError } from '../core'
import { CONNECTOR_ACT_METHOD } from './connector-act'

type Workspaces = Pick<BotConnectorsView, 'workspaces' | 'workspacesNote'>

const RefView = lazyZodSchema(() => z.object({ ref: z.string(), label: z.string() }))
const Workspace = lazyZodSchema(() =>
  RefView.extend({ source: z.string(), places: z.array(RefView).optional() })
)
// One workspace this build can't read drops only that one.
const PlacesResult = lazyZodSchema(() =>
  z.object({
    workspaces: z
      .array(z.unknown())
      .transform((entries) => entries.flatMap((entry) => Workspace.safeParse(entry).data ?? []))
  })
)
const CapabilitiesResult = lazyZodSchema(() =>
  z.object({
    sources: z.array(z.object({ source: z.string(), approveUrl: z.string().optional() }))
  })
)

export const BOT_CONNECTORS_METHOD = defineMethod({
  name: 'bots.connectors',
  permission: 'workspace',
  share: 'not-shared',
  params: BotConnectors,
  handler: async ({ callerSessionId }, context): Promise<BotConnectorsView> => {
    const { runtime, pairedDeviceId } = context
    runtime.bots.assertEnabled()
    // A session id names a chat only on its own host.
    const bot = pairedDeviceId === undefined ? botOfSession(runtime.bots, callerSessionId) : null
    if (!bot) {
      throw new InvalidArgumentError("Run this from a bot's chat.")
    }
    // The cloud's own words when it can't answer: signed out, not connected yet, or an older cloud.
    const act = (verb: 'capabilities' | 'places') =>
      CONNECTOR_ACT_METHOD.handler({ sessionId: callerSessionId, verb, args: {} }, context)
    const server = orcaSignInServer(runtime)
    const [gh, capabilities, places, dingtalk] = await Promise.all([
      readGhSignIn(),
      act('capabilities').catch((error: unknown) => (error instanceof Error ? error : null)),
      act('places').catch((error: unknown) => (error instanceof Error ? error : null)),
      bot.dingtalk && server === null && context.caller?.kind === 'local-cli'
        ? readDingTalkCliStatus(context.signal)
        : undefined
    ])
    const sources =
      capabilities && !(capabilities instanceof Error) && capabilities.ok
        ? CapabilitiesResult.safeParse(capabilities.result).data?.sources
        : undefined
    const listed =
      places && !(places instanceof Error) && places.ok
        ? PlacesResult.safeParse(places.result).data
        : undefined
    const workspaces: Workspaces = listed
      ? { workspaces: listed.workspaces }
      : {
          workspaces: [],
          workspacesNote:
            places instanceof Error
              ? places.message
              : places && !places.ok
                ? places.message
                : 'Orca Cloud could not list them.'
        }
    const googleConnect = await resolveGoogleConnect()
    return {
      bot: bot.name,
      services: botConnectorServices(
        bot,
        {
          gh,
          server,
          dingtalk,
          cloudFailure:
            capabilities instanceof Error
              ? capabilities.message
              : capabilities && !capabilities.ok
                ? capabilities.message
                : undefined,
          linear: (await runtime.linearStatus()).connected,
          google: (await googleConnect?.accounts()) ?? [],
          googleApp: Boolean(await googleConnect?.client()),
          googleDefault: googleConnect ? await readGoogleDefaultAccount() : { email: null }
        },
        sources
      ),
      ...workspaces
    }
  }
})

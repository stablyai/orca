import { z } from 'zod'
import { BoundedMap } from '../../shared/collections/bounded-map'
import { yieldToEventLoop } from '../../shared/concurrency/event-loop-yield'
import { isPlainRecord } from '../../shared/validation/plain-record'
import { AgentModelCatalogProbeError } from '../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'

export const PI_AI_ADAPTER = 'llm-pi-ai'

export type DshRouteCheck = (route: string, profile: unknown) => boolean

const DEFINITIONS = '#/$defs/'

const SCHEMA_DUMP = z.object({
  $defs: z.record(z.string(), z.unknown()),
  'x-cordis': z.object({
    entries: z.array(
      z.object({
        id: z.string().optional(),
        status: z.string().optional(),
        configRef: z.string().startsWith(DEFINITIONS).optional()
      })
    )
  })
})

async function readSchemaDump(dumpSchema: () => Promise<string>): Promise<string> {
  try {
    return await dumpSchema()
  } catch (error) {
    // A gap in any other plugin's schema makes DSH exit 1 after printing the whole document.
    if (error instanceof AgentModelCatalogProbeError && error.failedExit) {
      return error.failedExit.stdout
    }
    throw error
  }
}

async function buildRouteCheck(dump: string): Promise<DshRouteCheck> {
  const { $defs, 'x-cordis': cordis } = SCHEMA_DUMP.parse(JSON.parse(dump))
  const entry = cordis.entries.find(({ id }) => id === PI_AI_ADAPTER)
  const definition = $defs[entry?.configRef?.slice(DEFINITIONS.length) ?? '']
  if (entry?.status !== 'schema' || !isPlainRecord(definition)) {
    throw new Error('DSH printed no schema for its provider routes')
  }
  await yieldToEventLoop()
  const config = z.fromJSONSchema(
    JSON.parse(
      JSON.stringify({ ...definition, $defs: { loaderExpression: $defs.loaderExpression } }),
      // zod cannot convert `not`; DSH only repeats "not null" beside constants, which exclude it.
      (key, value) => (key === 'not' && value?.type === 'null' ? undefined : value)
    )
  )
  await yieldToEventLoop()
  return (route, profile) => config.safeParse({ providers: { [route]: profile } }).success
}

const routeChecks = new BoundedMap<string, Promise<DshRouteCheck>>({ maxEntries: 4 })

/** Whether the installed DSH accepts a provider route: one it rejects takes every other route down. */
export function dshRouteCheck(
  cliIdentity: string,
  dumpSchema: () => Promise<string>
): Promise<DshRouteCheck> {
  let check = routeChecks.get(cliIdentity)
  if (!check) {
    check = readSchemaDump(dumpSchema).then((dump) =>
      buildRouteCheck(dump).catch((error: unknown) => {
        console.warn('[dsh] The DSH provider schema could not be read:', error)
        return () => false
      })
    )
    routeChecks.set(cliIdentity, check)
    check.catch(() => routeChecks.delete(cliIdentity))
  }
  return check
}

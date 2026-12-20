import { organisation, safeMessage } from './engine-workflows.mjs'
import { sampleMode } from './sample-mode.mjs'

const EMPTY = { organisation: null, definitions: [], error: null }
const CHANGED = 'The organisation changed. Refresh and try again.'

/**
 * Agents and skills stored for the whole organisation; the engine validates and enforces roles.
 * @param {import('orca/worker').OrcaWorker} orca
 * @param {ReturnType<import('./engine.mjs').createEngineSource>} engine
 */
export function registerOrgDefinitions(orca, engine) {
  const connect = async () => ((await sampleMode(orca)) ? null : engine.client())

  orca.panels.handle('orgDefinitions', () =>
    engine.consistent(async () => {
      try {
        const client = await connect()
        if (!client) {
          return EMPTY
        }
        return {
          organisation: await organisation(orca),
          definitions: await client.definitions.list(),
          error: null
        }
      } catch (error) {
        return { ...EMPTY, error: safeMessage(error) }
      }
    })
  )

  // A change must land in the organisation the panel was showing.
  const inOrganisation = (run) => async (input) => {
    try {
      const client = await connect()
      if (!client || (await organisation(orca)) !== input?.organisation) {
        return { error: CHANGED }
      }
      return { error: null, ...(await run(client, input)) }
    } catch (error) {
      return { error: safeMessage(error) }
    }
  }

  orca.panels.handle(
    'orgDefinitionOpen',
    inOrganisation(async (client, { kind, name }) => {
      const { content, version } = await client.definitions.get(kind, name)
      return { content, version }
    })
  )
  orca.panels.handle(
    'orgDefinitionSave',
    inOrganisation(async (client, { kind, name, content, version }) => {
      // No version creates; the engine refuses a name already in use.
      await client.definitions.save({ kind, name, content, version: version ?? undefined })
    })
  )
  orca.panels.handle(
    'orgDefinitionToggle',
    inOrganisation(async (client, { kind, name, disabled }) => {
      await client.definitions.setDisabled(kind, name, disabled)
    })
  )
}

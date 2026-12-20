import { organisation, safeMessage } from './engine-workflows.mjs'
import { sampleMode } from './sample-mode.mjs'

const EMPTY = { organisation: null, members: [], error: null }

/**
 * @param {import('orca/worker').OrcaWorker} orca
 * @param {ReturnType<import('./engine.mjs').createEngineSource>} engine
 */
export function registerMembers(orca, engine) {
  const connect = async () => ((await sampleMode(orca)) ? null : engine.client())

  orca.panels.handle('members', async () => {
    try {
      const client = await connect()
      if (!client) {
        return EMPTY
      }
      const members = await client.members.list()
      return { organisation: await organisation(orca), members, error: null }
    } catch (error) {
      return { ...EMPTY, error: safeMessage(error) }
    }
  })

  // Roles and owner protections are enforced by the engine; its refusal is shown as is.
  orca.panels.handle('memberSave', async (input) => {
    try {
      const client = await connect()
      if (!client || (await organisation(orca)) !== input?.organisation) {
        return { error: 'The organisation changed. Refresh and try again.' }
      }
      if (input.action === 'add') {
        await client.members.add(String(input.name ?? '').trim(), input.role)
      } else if (input.action === 'setRole') {
        await client.members.setRole(input.id, input.role)
      } else if (input.action === 'remove') {
        await client.members.remove(input.id)
      } else {
        return { error: 'Unknown action' }
      }
      return { error: null }
    } catch (error) {
      return { error: safeMessage(error) }
    }
  })
}

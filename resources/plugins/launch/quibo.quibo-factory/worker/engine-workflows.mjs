import { isEngineError } from './engine.mjs'
import { SAMPLE_REFUSAL, SAMPLE_WORKFLOWS } from './sample-factory.mjs'
import { activeOrganisation, listOrganisations } from './organisations.mjs'
import { sampleMode } from './sample-mode.mjs'

const EMPTY = { organisation: null, workflows: [], machines: [], error: null }

export async function organisation(orca) {
  const org = await activeOrganisation(orca)
  // Saved orgs can share a host, so their names tell them apart.
  if ((await listOrganisations(orca)).length > 1) {
    return org.name
  }
  try {
    return new URL(org?.engineUrl).host || null
  } catch {
    return null
  }
}

export const safeMessage = (error) => (isEngineError(error) ? error.message : 'Cannot reach the engine')

/**
 * @param {import('orca/worker').OrcaWorker} orca
 * @param {ReturnType<import('./engine.mjs').createEngineSource>} engine
 */
export function registerWorkflows(orca, engine) {
  orca.panels.handle('workflows', () =>
    engine.consistent(async () => {
      try {
        if (await sampleMode(orca)) {
          return SAMPLE_WORKFLOWS
        }
        const client = await engine.client()
        if (!client) {
          return EMPTY
        }
        const [workflows, machines] = await Promise.all([
          client.workflows.list(),
          client.machines.list()
        ])
        return {
          organisation: await organisation(orca),
          workflows,
          machines: machines.map(({ id, name }) => ({ id, name })),
          error: null
        }
      } catch (error) {
        return { ...EMPTY, error: safeMessage(error) }
      }
    })
  )

  // The engine validates the workflow and enforces the owner/admin role.
  orca.panels.handle('workflowSave', async (input) => {
    try {
      if (await sampleMode(orca)) {
        return { error: SAMPLE_REFUSAL }
      }
      const client = await engine.client()
      if (!client || (await organisation(orca)) !== input?.organisation) {
        return { error: 'The organisation changed. Refresh and try again.' }
      }
      const name = String(input.workflow?.name ?? '').trim()
      // `save` is an upsert, so creating must not silently replace one.
      if (input.create && (await client.workflows.list()).some((entry) => entry.name === name)) {
        return { error: 'A workflow with that name already exists' }
      }
      await client.workflows.save({ ...input.workflow, name })
      return { error: null }
    } catch (error) {
      return { error: safeMessage(error) }
    }
  })
}

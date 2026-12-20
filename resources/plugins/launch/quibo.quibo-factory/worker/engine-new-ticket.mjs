import { organisation, safeMessage } from './engine-workflows.mjs'
import { sampleMode } from './sample-mode.mjs'

const EMPTY = { organisation: null, projects: [], workflows: [], sample: false, error: null }
const NOT_CONNECTED = 'Set the engine URL in the plugin settings to create tickets.'

/**
 * @param {import('orca/worker').OrcaWorker} orca
 * @param {ReturnType<import('./engine.mjs').createEngineSource>} engine
 */
export function registerNewTicket(orca, engine) {
  orca.panels.handle('ticketForm', () =>
    engine.consistent(async () => {
      if (await sampleMode(orca)) {
        return { ...EMPTY, projects: [{ id: 'sample', name: 'Sample project' }], sample: true }
      }
      try {
        const client = await engine.client()
        if (!client) {
          return { ...EMPTY, error: NOT_CONNECTED }
        }
        const [projects, workflows] = await Promise.all([
          client.members.projects(),
          client.workflows.list()
        ])
        return {
          ...EMPTY,
          organisation: await organisation(orca),
          projects: projects.map(({ id, name }) => ({ id, name })),
          workflows: workflows.filter((entry) => !entry.disabled).map((entry) => entry.name)
        }
      } catch (error) {
        return { ...EMPTY, error: safeMessage(error) }
      }
    })
  )

  // The engine validates the ticket and enforces the writer role.
  orca.panels.handle('ticketCreate', async (input) => {
    try {
      if (await sampleMode(orca)) {
        return { error: 'Sample data is on, so no ticket is created.' }
      }
      const client = await engine.client()
      if (!client || (await organisation(orca)) !== input?.organisation) {
        return { error: 'The organisation changed. Refresh and try again.' }
      }
      const priority = String(input.priority ?? '').trim()
      if (priority && !/^-?\d{1,9}$/.test(priority)) {
        return { error: 'Priority must be a whole number' }
      }
      await client.tickets.create({
        projectId: String(input.projectId ?? ''),
        title: String(input.title ?? '').trim(),
        body: String(input.body ?? '').trim(),
        ...(priority ? { priority: Number(priority) } : {}),
        ...(input.workflowName ? { workflowName: String(input.workflowName) } : {})
      })
      return { error: null }
    } catch (error) {
      return { error: safeMessage(error) }
    }
  })
}

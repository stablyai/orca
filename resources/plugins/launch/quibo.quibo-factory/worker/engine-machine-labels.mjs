import { hostname } from 'node:os'
import { engineCardId } from './quibo-core.mjs'
import { sampleMode } from './sample-mode.mjs'

function label({ name, kind }) {
  if (kind === 'cloud') {
    return 'cloud'
  }
  if (/mac-?book/i.test(name)) {
    return 'MacBook'
  }
  return /mini/i.test(name) ? 'mini' : name.replace(/\.(local|lan)$/i, '')
}

/** The claiming machine, else the one the workflow pins the ticket to. */
async function cardLabels(engine) {
  const [tickets, claims, machines, workflows] = await Promise.all([
    engine.tickets.list(),
    engine.claims.list(),
    engine.machines.list(),
    engine.workflows.list()
  ])
  const names = new Map(machines.map((machine) => [machine.id, label(machine)]))
  const claimed = new Map(claims.map((claim) => [claim.ticketId, claim.machineId]))
  const rules = new Map(workflows.map((workflow) => [workflow.name, workflow.runner]))
  const labels = {}
  for (const ticket of tickets) {
    const rule = rules.get(ticket.workflowName)
    const machineId = claimed.get(ticket.id) ?? (rule?.kind === 'machine' ? rule.machineId : null)
    const found = names.get(machineId) ?? (rule?.kind === 'cloud-only' ? 'cloud' : null)
    if (found) {
      labels[engineCardId(ticket)] = found
    }
  }
  return labels
}

export function registerMachineLabels(orca, engine) {
  orca.panels.handle('machine-labels', async () => {
    // Local herdr workers always run on this machine.
    const here = label({ name: hostname(), kind: 'computer' })
    try {
      const client = (await sampleMode(orca)) ? null : await engine.client()
      return { here, labels: client ? await cardLabels(client) : {} }
    } catch {
      // Unknown is not "Not assigned", so the panel shows no card labels.
      return { here, labels: null }
    }
  })
}

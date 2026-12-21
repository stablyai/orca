/** The machine this computer is, as the engine knows it; null when the engine does not list it. */
export async function readConnectedMachine(client) {
  const [machines, actor] = await Promise.all([client.machines.list(), client.actor()])
  const self = machines.find((machine) => machine.id === actor.machineId)
  return self ? { name: String(self.name ?? ''), runAgents: self.runAgents === true } : null
}

/** Hover and click text for the engine connection item: where it connects and what this machine does. */
export function describeConnection({ url, machine }) {
  const machinePart = machine ? `Machine ${machine.name || 'unnamed'}` : 'Machine unknown'
  const agentsPart = machine ? `Run agents ${machine.runAgents ? 'ON' : 'OFF'}` : 'Run agents unknown'
  return [`Engine ${url}`, machinePart, agentsPart].join(' · ')
}

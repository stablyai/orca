// Whether a launch's preparation last wrote Orca's own status plugin for each plugin agent.
const lastStatusWrite = new Map<string, boolean>()

export function notePluginStatusWrite(agent: string, written: boolean): void {
  lastStatusWrite.set(agent, written)
}

export function wasPluginStatusWritten(agent: string): boolean {
  return lastStatusWrite.get(agent) === true
}

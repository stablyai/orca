type Loose = Readonly<Record<string, unknown>>

const isLoose = (value: unknown): value is Loose => !!value && typeof value === 'object'

/** When each snoozed thread's time left was read. A row that has not changed is not sent again, so it only ages here. */
const readAt = new WeakMap<object, number>()

function snoozedThread(agent: unknown): Loose | undefined {
  const thread = isLoose(agent) ? agent.thread : undefined
  return isLoose(thread) && typeof thread.snoozedForMs === 'number' ? thread : undefined
}

export function noteSnoozesRead(row: Loose): void {
  for (const agent of Array.isArray(row.agents) ? row.agents : []) {
    const thread = snoozedThread(agent)
    if (thread) {
      readAt.set(thread, Date.now())
    }
  }
}

/** The row with the time its snoozes have left now. */
export function withSnoozesAged<Row extends Loose>(row: Row): Row {
  const agents: unknown[] = Array.isArray(row.agents) ? row.agents : []
  if (!agents.some(snoozedThread)) {
    return row
  }
  const now = Date.now()
  const aged = agents.map((agent) => {
    const thread = snoozedThread(agent)
    if (!thread || !isLoose(agent)) {
      return agent
    }
    const left = Number(thread.snoozedForMs) - (now - (readAt.get(thread) ?? now))
    return { ...agent, thread: { ...thread, snoozedForMs: Math.max(0, left) } }
  })
  return { ...row, agents: aged }
}

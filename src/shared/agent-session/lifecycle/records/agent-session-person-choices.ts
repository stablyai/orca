/** Whether this chat's agent may start workers in its provider's cloud, as the person set it here. */
export type AgentSessionCloudWorkers = 'on' | 'off'

export function isAgentSessionCloudWorkers(value: unknown): value is AgentSessionCloudWorkers {
  return value === 'on' || value === 'off'
}

/** What the person chose for one chat, on every device. A malformed one is dropped on read, and
 *  older hosts omit both. */
export type AgentSessionPersonChoices = {
  /** The newest async question row they skipped: it and every earlier question stop waiting on
   *  them. A client of an older host hides a skipped card on that screen only. */
  asyncQuestionsSkippedThrough?: string
  /** Absent follows the host's setting. */
  cloudWorkers?: AgentSessionCloudWorkers
}

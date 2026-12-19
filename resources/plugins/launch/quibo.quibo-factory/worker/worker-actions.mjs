import { parseWorkerName, runWorkerAction, workerTarget } from './quibo-herdr.mjs'

const AUDIT_KEY = 'workerAudit'
const AUDIT_LIMIT = 100
const SHOWN = 5

/**
 * Pause/Resume/Stop plus their audit log, kept in the plugin's own storage.
 * @param {import('orca/worker').OrcaWorker} orca
 */
export function createWorkerActions(orca) {
  // Paused is our own fact: the host only reports the session as idle.
  const paused = new Map()
  let writes = Promise.resolve()

  const stored = async () => {
    const log = await orca.storage.get(AUDIT_KEY)
    return Array.isArray(log) ? log : []
  }

  // Appends run one at a time so two clicks cannot drop an entry.
  function record(entry) {
    writes = writes
      .then(async () => {
        const log = [entry, ...(await stored())].slice(0, AUDIT_LIMIT)
        await orca.storage.set(AUDIT_KEY, log)
      })
      .catch(() => {})
    return writes
  }

  return {
    async run(host, { action, target }) {
      let error
      try {
        error = await runWorkerAction(host, action, target)
      } catch (cause) {
        error = cause instanceof Error ? cause.message : String(cause)
      }
      if (error === null && action === 'pause') {
        paused.set(target.paneId, target.session)
      } else if (error === null) {
        paused.delete(target.paneId)
      }
      await record({ at: Date.now(), action, name: target.name, paneId: target.paneId, error })
      return { error }
    },

    async state(agents) {
      const workers = agents.filter((agent) => agent.name && parseWorkerName(agent.name))
      const targets = Object.fromEntries(workers.map((a) => [a.paneId, workerTarget(a)]))
      for (const [paneId, session] of paused) {
        const agent = workers.find((candidate) => candidate.paneId === paneId)
        // Work started again, or the pane now holds another conversation.
        if (!agent || agent.status === 'working' || targets[paneId].session !== session) {
          paused.delete(paneId)
        }
      }
      return { targets, paused: [...paused.keys()] }
    },

    recent: async () => (await stored()).slice(0, SHOWN)
  }
}

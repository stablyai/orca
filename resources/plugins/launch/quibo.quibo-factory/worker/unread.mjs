import { openReader } from './reader.mjs'
import { sampleMode } from './sample-mode.mjs'
import { createStatusRules } from './ticket-card.mjs'

const POLL_MS = 60_000
// Sample rows are invented, so their acks live only in this process.
const ackedSamples = new Set()

export function ackSample(id) {
  ackedSamples.add(id)
}

export function isUnread(row) {
  return !row.read_at && !ackedSamples.has(Number(row.id))
}

/** The names a person reads mail as; other agents' mail is never theirs to ack. */
export async function humanNames(orca) {
  const value = String((await orca.settings.get('needsHumanWaiters')) ?? '').trim() || 'human'
  return createStatusRules({ waiters: value, canaryPattern: '' }).waiters
}

export function isFor(row, names) {
  return names.has(String(row.recipient ?? '').trim().toLowerCase())
}

/** @param {import('orca/worker').OrcaWorker} orca */
export async function showUnread(orca, count) {
  if (!orca.host?.has('statusBar.update')) {
    return
  }
  try {
    await orca.host.call('statusBar.update', {
      id: 'inbox',
      icon: 'bell',
      text: String(count),
      tooltip: `${count} unread in the Quibo Inbox`,
      visible: count > 0
    })
  } catch (error) {
    orca.log(`Unread badge not updated: ${error?.message}`)
  }
}

/** @param {import('orca/worker').OrcaWorker} orca */
export function watchUnread(orca) {
  const poll = async () => {
    try {
      const envFile = String((await orca.settings.get('envFile')) ?? '').trim()
      const reader = await openReader(envFile, await sampleMode(orca))
      try {
        const [rows, names] = await Promise.all([reader.messages({ limit: 100 }), humanNames(orca)])
        await showUnread(orca, rows.filter((row) => isUnread(row) && isFor(row, names)).length)
      } finally {
        await reader.close()
      }
    } catch {
      // The Inbox panel reports why; a stale count would mislead.
      await showUnread(orca, 0)
    }
  }
  void poll()
  setInterval(poll, POLL_MS).unref?.()
}

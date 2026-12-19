import {
  compactBlockedReason,
  compactTargetError,
  contextLevel,
  contextThresholds,
  createContextReader
} from './quibo-herdr.mjs'

// herdr can take a few seconds to report a session as working again.
const RESEND_MS = 15_000

const UNKNOWN = {
  unsupported: 'this runtime does not report usage',
  'no-session': 'herdr reports no session for this pane',
  'no-transcript': 'no transcript found on this machine',
  'no-usage': 'no usage recorded yet',
  compacted: 'compacted, waiting for the next response'
}

const count = new Intl.NumberFormat('en-US')
const share = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 })

function meter(reading, limits) {
  if (reading.state !== 'known') {
    return { text: `Context unknown: ${UNKNOWN[reading.reason]}`, tone: 'neutral', level: null }
  }
  const { tokens, windowTokens } = reading
  // Readings are cached per transcript, so a changed setting is applied here.
  const level = contextLevel(tokens, limits)
  const window = windowTokens
    ? `${share.format(tokens / windowTokens)} of ${count.format(windowTokens)}`
    : 'window unknown'
  const note = {
    ok: '',
    warn: ` · over ${count.format(limits.warn)}`,
    alert: ` · over ${count.format(limits.handoff)}, hand off to a fresh agent`
  }[level]
  const tone = { ok: 'neutral', warn: 'warning', alert: 'danger' }[level]
  return { text: `Context ${count.format(tokens)} tokens (${window})${note}`, tone, level }
}

export function createContextMeter(read = createContextReader()) {
  const sent = new Map()

  const recentlySent = (paneId) => Date.now() - (sent.get(paneId) ?? -RESEND_MS) < RESEND_MS

  return {
    /** Meter rows by pane id, for the agents the panel shows. */
    async rows(agents, paneIds, limits = contextThresholds()) {
      const shown = agents.filter((agent) => paneIds.has(agent.paneId) && agent.name)
      const rows = await Promise.all(
        shown.map(async (agent) => {
          const blocked = recentlySent(agent.paneId)
            ? 'Compact was just sent'
            : compactBlockedReason(agent)
          const target = {
            paneId: agent.paneId,
            name: agent.name,
            session: agent.session?.value ?? null
          }
          return [agent.paneId, { ...meter(await read(agent), limits), target, blocked }]
        })
      )
      return Object.fromEntries(rows)
    },

    async compact(adapter, target) {
      const agents = await adapter.agents()
      const error = recentlySent(target.paneId)
        ? 'Compact was just sent'
        : compactTargetError(agents, target)
      if (error) {
        return { error }
      }
      // Marked before sending, so a second click cannot type it twice.
      sent.set(target.paneId, Date.now())
      await adapter.tell(target.paneId, '/compact')
      return { error: null }
    }
  }
}

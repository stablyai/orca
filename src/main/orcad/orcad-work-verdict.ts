// The verdict a session-capped host (Orca Cloud) polls to decide renew, idle sleep or rollover.
// Unlike idle exit it ignores open clients and live shells: a connected desktop is not work.
import type { OrcadWorkVerdict } from '../../shared/hosted-sandbox/hosted-session-events'
import type { OrcadIdleProbe } from './host-lifecycle/idle-exit/orcad-idle-exit-monitor'

let probes: readonly OrcadIdleProbe[] | null = null
let agentStates: (() => readonly { state: string }[]) | null = null
let idleSince: number | null = null

/** An agent in one of these has ended its turn and waits on a person (answer, approval, review). */
const AWAITING_HUMAN_STATES = new Set(['waiting', 'blocked', 'done'])

/** orcad installs its work probes once serving; other runtimes answer unverifiable. */
export function installOrcadWorkProbes(ports: {
  agentStates: () => readonly { state: string }[]
  automationsBusy: () => boolean
  emulatorsBusy: () => Promise<boolean>
  /** An explicit keep-awake hold (orcad-keep-awake.ts) reads as work, so nothing sleeps the sandbox under it. */
  keepAwakeHeld?: () => Promise<boolean>
}): void {
  const verdict = (busy: boolean): 'busy' | 'idle' => (busy ? 'busy' : 'idle')
  probes = [
    { name: 'agents', read: () => verdict(ports.agentStates().some((e) => e.state === 'working')) },
    { name: 'automations', read: () => verdict(ports.automationsBusy()) },
    { name: 'emulators', read: async () => verdict(await ports.emulatorsBusy()) },
    ...(ports.keepAwakeHeld
      ? [{ name: 'keep-awake', read: async () => verdict(await ports.keepAwakeHeld!()) }]
      : [])
  ]
  agentStates = ports.agentStates
  idleSince = null
}

export async function readOrcadWorkVerdict(
  lastPtyInputAt: number | null,
  now = Date.now()
): Promise<OrcadWorkVerdict> {
  if (!probes) {
    return { verdict: 'unverifiable', idleSince: null, lastPtyInputAt }
  }
  for (const probe of probes) {
    const verdict = await Promise.resolve()
      .then(probe.read)
      .catch(() => 'unverifiable' as const)
    if (verdict !== 'idle') {
      idleSince = null
      return { verdict, idleSince: null, lastPtyInputAt }
    }
  }
  idleSince ??= now
  // Lets the control plane sleep sooner with the laptop closed; a failed read is no claim.
  let awaitingHuman = false
  try {
    awaitingHuman = agentStates?.().some((entry) => AWAITING_HUMAN_STATES.has(entry.state)) ?? false
  } catch {}
  return { verdict: 'idle', idleSince, lastPtyInputAt, awaitingHuman }
}

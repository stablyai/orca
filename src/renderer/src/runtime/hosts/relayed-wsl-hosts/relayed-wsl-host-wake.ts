// Wake on a host its paired machine stopped idle: nothing automatic reads such a host, so a person
// asks for it here (or opens one of its workspaces). Its machine wakes it for this call alone.
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { RelayedWslHostView } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import {
  isLoadableRelayedWslHost,
  relayedWslHostOf
} from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { refreshRelayedWslHostsFresh } from './relayed-wsl-host-catalog'
import { relayedWslHostUnavailable } from '@/runtime/hosts/platform/relayed-wsl-host-platform-fact'
import {
  readRuntimeStatuses,
  runtimeHostStatusEntry
} from '@/store/slices/runtime-status/views/runtime-status-owner'
import { runtimeHostContactForEntry } from '../../../../../shared/remote-runtime/host-status/runtime-host-contact'

const waking = new Map<string, Promise<boolean>>()
const told = new Map<string, Promise<boolean>>()

/** "Couldn't wake <distro> on <machine>", what a failed wake tells the person. */
export function relayedWslHostWakeFailedMessage(
  host: Pick<RelayedWslHostView, 'distro' | 'pairedName'>
): string {
  return translate(
    'hosts.relayedWsl.wakeFailed',
    'Couldn’t wake {{distro}} on {{machine}}. Check it in Orca on {{machine}}.',
    { distro: host.distro, machine: host.pairedName }
  )
}

/** One person's call that wakes the host, told nothing: its caller says why it failed. Repeated
 *  asks share one wake. */
function wakeRelayedWslHostQuietly(host: RelayedWslHostView): Promise<boolean> {
  const { environmentId } = host
  const pending = waking.get(environmentId)
  if (pending) {
    return pending
  }
  const wake = callRuntimeRpc({ kind: 'environment', environmentId }, 'ui.get', undefined, {
    wake: true,
    // A status read wakes a host only rarely; this call is the person's, so it always does.
    skipCompatibilityCheck: true,
    timeoutMs: 60_000
  })
    .then(() => true)
    .catch(() => false)
    .finally(() => waking.delete(environmentId))
  waking.set(environmentId, wake)
  return wake
}

/** One person's call that wakes the host; its answer re-reads the host list, so its streams,
 *  workspaces and bots follow it awake. Repeated clicks share one wake and one failure toast. */
export function wakeRelayedWslHost(host: RelayedWslHostView): Promise<boolean> {
  const { environmentId } = host
  const pending = told.get(environmentId)
  if (pending) {
    return pending
  }
  const wake = wakeRelayedWslHostQuietly(host)
    .then((woke) => {
      if (!woke) {
        toast.error(relayedWslHostWakeFailedMessage(host))
      }
      return woke
    })
    .finally(() => told.delete(environmentId))
  told.set(environmentId, wake)
  return wake
}

// Inside a relayed open's 27 s budget: the wake itself already waited for the host, so this only
// bounds the list reads until its machine relays to it again.
const RELIST_AFTER_WAKE_TIMEOUT_MS = 15_000
// Between list reads while the machine's socket to the woken host reconnects.
const RELIST_AFTER_WAKE_PAUSE_MS = 1_000

export type RelayedWslHostUserActWake = 'not-asleep' | 'woken' | 'wake-failed'

/** A person's act (New Terminal, a host command, a resume) on a host its machine stopped idle and
 *  can wake now: wake it, then read its machine's list until that machine relays to it again (or
 *  the budget runs out), so the act's own check sees it reachable. A host still listed idle or
 *  unreachable is left to that check, which refuses it: its verdict is never skipped. Anything but
 *  an asleep verdict (its machine offline, an update needed) is the check's to say; no wake. */
export async function wakeIdleRelayedWslHostForUserAct(
  environmentId: string,
  { quiet = false }: { quiet?: boolean } = {}
): Promise<RelayedWslHostUserActWake> {
  const view = relayedWslHostOf(toRuntimeExecutionHostId(environmentId))
  if (
    !view ||
    relayedWslHostUnavailable(environmentId, readRuntimeStatuses())?.recovery !== 'wakeHost'
  ) {
    return 'not-asleep'
  }
  if (!(await (quiet ? wakeRelayedWslHostQuietly(view) : wakeRelayedWslHost(view)))) {
    return 'wake-failed'
  }
  const deadline = Date.now() + RELIST_AFTER_WAKE_TIMEOUT_MS
  while (Date.now() < deadline) {
    await withinMs(
      refreshRelayedWslHostsFresh(view.pairedEnvironmentId).catch(() => undefined),
      deadline - Date.now()
    )
    const listed = relayedWslHostOf(toRuntimeExecutionHostId(environmentId))
    if (!listed || (!listed.idle && isLoadableRelayedWslHost(listed)) || noLongerWaking(listed)) {
      break
    }
    await sleep(Math.min(RELIST_AFTER_WAKE_PAUSE_MS, deadline - Date.now()))
  }
  return 'woken'
}

// Listed stopped or needing an update, or its machine dropped off: more reads won't help, so the
// act's own check says why now instead of after the budget.
function noLongerWaking(listed: RelayedWslHostView): boolean {
  if (listed.stopped === true || listed.needsUpdate === true) {
    return true
  }
  const contact = runtimeHostContactForEntry(
    runtimeHostStatusEntry(readRuntimeStatuses(), listed.pairedEnvironmentId)
  )
  // A check still in flight is not a drop: keep reading, as the platform fact keeps it pending.
  return contact.verdict === 'unverifiable'
    ? !MACHINE_CONTACT_PENDING.has(contact.reason)
    : contact.verdict !== 'live'
}
const MACHINE_CONTACT_PENDING = new Set(['checking', 'transport-connecting', 'never-asked'])

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)))
}

async function withinMs(step: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([
    step,
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, Math.max(0, ms))
    })
  ]).finally(() => clearTimeout(timer))
}

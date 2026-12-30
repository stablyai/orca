import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import {
  runtimeStatusSubscriptionsFor,
  type RuntimeStatuses
} from '@/store/slices/runtime-status/views/runtime-status-subscriptions'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import {
  isFollowableRelayedWslHost,
  relayedWslHostOf,
  subscribeRelayedWslHosts
} from '#shared/remote-runtime/relay/relayed-wsl-hosts'
import { runtimeEnvironmentContinuityStamp } from '../../rpc/environment-revisions/runtime-environment-revision'

/** This client's contact with an environment's runtime at one moment; compare with `runtimeHostContactRegainedSince`. */
export type RuntimeHostContact = { readonly marks: string; readonly wslReady: boolean }

type ContactWatch = {
  environmentId: string
  listener: () => void
  contact: RuntimeHostContact
  active: boolean
}

function contactMarks(statuses: RuntimeStatuses, environmentId: string): string {
  const entry = statuses.get(environmentId)
  return entry
    ? JSON.stringify([
        entry.hostContactEpoch ?? 0,
        entry.connectionGeneration ?? 0,
        runtimeEnvironmentContinuityStamp(environmentId)
      ])
    : runtimeEnvironmentContinuityStamp(environmentId)
}

function wslHostReady(state: AppState, environmentId: string): boolean {
  // A relayed host is reached only while its machine is in contact and lists it as ready.
  const relayed = relayedWslHostOf(toRuntimeExecutionHostId(environmentId))
  if (relayed) {
    return isFollowableRelayedWslHost(relayed)
  }
  // Optional: test stores built from one slice carry no WSL host statuses.
  return state.wslHostStatuses?.[environmentId]?.state === 'ready'
}

const watchesByEnvironment = new Map<string, Set<ContactWatch>>()
let stopSources: (() => void) | null = null

function currentContact(
  state: AppState,
  statuses: RuntimeStatuses,
  environmentId: string
): RuntimeHostContact {
  return {
    marks: contactMarks(statuses, environmentId),
    wslReady: wslHostReady(state, environmentId)
  }
}

function contactRegainedBetween(before: RuntimeHostContact, after: RuntimeHostContact): boolean {
  return after.marks !== before.marks || (after.wslReady && !before.wslReady)
}

export function readRuntimeHostContact(environmentId: string): RuntimeHostContact {
  return currentContact(
    useAppStore.getState(),
    runtimeStatusSubscriptionsFor(useAppStore).readStatuses(),
    environmentId
  )
}

/** Whether contact with the environment's runtime was regained after `contact` was read. */
export function runtimeHostContactRegainedSince(
  contact: RuntimeHostContact,
  environmentId: string
): boolean {
  return contactRegainedBetween(contact, readRuntimeHostContact(environmentId))
}

function regained(watch: ContactWatch, state: AppState, statuses: RuntimeStatuses): boolean {
  const contact = currentContact(state, statuses, watch.environmentId)
  const regainedContact = contactRegainedBetween(watch.contact, contact)
  watch.contact = contact
  return regainedContact
}

function evaluate(environmentIds: Iterable<string>): void {
  const state = useAppStore.getState()
  const statuses = runtimeStatusSubscriptionsFor(useAppStore).readStatuses()
  const due: ContactWatch[] = []
  for (const environmentId of environmentIds) {
    for (const watch of watchesByEnvironment.get(environmentId) ?? []) {
      if (regained(watch, state, statuses)) {
        due.push(watch)
      }
    }
  }
  // Every baseline is set before a listener can commit a nested write.
  for (const watch of due) {
    if (!watch.active) {
      continue
    }
    // Baselines already moved, so one failing watcher must not swallow another's wake.
    try {
      watch.listener()
    } catch (error) {
      console.error('Runtime host contact watcher failed', error)
    }
  }
}

function ensureSources(): void {
  if (stopSources) {
    return
  }
  // A status write re-checks only the hosts it touched; catalog and WSL changes re-check every host.
  const stopStatuses = runtimeStatusSubscriptionsFor(useAppStore).subscribeStatusChanges((change) =>
    evaluate([...change.ids])
  )
  const stopStore = useAppStore.subscribe((state, previous) => {
    if (
      state.wslHostStatuses !== previous.wslHostStatuses ||
      state.runtimeEnvironments !== previous.runtimeEnvironments
    ) {
      evaluate([...watchesByEnvironment.keys()])
    }
  })
  const stopRelayed = subscribeRelayedWslHosts(() => evaluate([...watchesByEnvironment.keys()]))
  stopSources = () => {
    stopRelayed()
    stopStatuses()
    stopStore()
  }
}

/**
 * Calls `listener` each time this client regains contact with an environment's runtime: the
 * same-runtime return (`hostContactEpoch`) or a new runtime session (`connectionGeneration`),
 * resolved pairing continuity published by runtime-status.ts, or its WSL host's connection (or a
 * relayed host, through its machine) becoming ready, which a status kept verified across a
 * relaunch does not show.
 */
export function subscribeRuntimeHostContactRegained(
  environmentId: string,
  listener: () => void
): () => void {
  const watch: ContactWatch = {
    environmentId,
    listener,
    contact: readRuntimeHostContact(environmentId),
    active: true
  }
  ensureSources()
  let watches = watchesByEnvironment.get(environmentId)
  if (!watches) {
    watches = new Set()
    watchesByEnvironment.set(environmentId, watches)
  }
  watches.add(watch)
  const owned = watches
  return () => {
    if (!watch.active) {
      return
    }
    watch.active = false
    owned.delete(watch)
    if (owned.size === 0 && watchesByEnvironment.get(environmentId) === owned) {
      watchesByEnvironment.delete(environmentId)
    }
    if (watchesByEnvironment.size === 0) {
      stopSources?.()
      stopSources = null
    }
  }
}

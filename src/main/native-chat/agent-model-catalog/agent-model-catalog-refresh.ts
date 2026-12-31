import { resolveAgentModelCatalogAccount } from './agent-model-catalog-account-resolution'
import type { AgentModelCatalogAdmission } from './agent-model-catalog-admission'
import { agentModelCatalogFingerprint } from './agent-model-catalog-fingerprint'
import { independentAgentModelCatalog } from '#shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import type {
  AgentModelCatalogReadParams,
  AgentModelCatalogServiceDeps
} from './agent-model-catalog-service-contract'
import type { AgentModelCatalogReadRecords } from './agent-model-catalog-running-account'
import {
  agentModelCatalogDefaultFollowsAccount,
  agentModelCatalogListedDefault
} from './agent-model-catalog-workspace'
import { resolveAgentModelCatalogScope } from './agent-model-catalog-scope'
import { scopedAgentModelCatalogLister } from './agent-model-catalog-scoped-lister'
import { seedAccountList } from './agent-model-catalog-account-list'
import type { AgentModelCatalogEntry } from './agent-model-catalog-entry'
import {
  agentModelCatalogReleasedOwner,
  bindAgentModelCatalogScope,
  type AgentModelCatalogBinding
} from './agent-model-catalog-snapshot'
import type { AgentModelCatalogReadOperation } from './agent-model-catalog-operation'
import type { InFlightListing } from './agent-model-catalog-lister'
import type { AgentSessionUnavailable } from '#shared/agent-session/failures/agent-session-availability'
import {
  recordModelCatalogRelist,
  unavailableRelistOutcome
} from '../../telemetry/model-catalog-relist-telemetry'

/** What a refresh resolves, captured when it starts; no reader's session, deadline or callback. */
export type AgentModelCatalogLaunch = {
  agent: string
  records: AgentModelCatalogReadRecords
  workspacePath?: string | null
  inSessionWorkspace?: true
  legacy?: boolean
  /** Resolves saved scope only and lists nothing (a saved-only read, or a deleted chat's). */
  passive: boolean
  bindingKey: string
  identity: string
}

export type AgentModelCatalogRefresh = {
  invalidated?: AbortSignal
  current: () => boolean
  /** Its scope is bound and the listing it found started (or none was due), or it ended. */
  listing: Promise<void>
  /** Its inputs are checked (a due listing reruns the lookup next, or it is bound), or it ended. */
  inputsChecked: Promise<void>
  /** The folder's default settings reached its binding, or it ended. */
  defaults: Promise<void>
  /** Its listing ingested and the account's list seeded, or it ended. */
  done: Promise<void>
  hold: (reader: AgentModelCatalogReadOperation) => void
  /** Also lists efforts for a reader's selected model. */
  want: (model: string | undefined) => void
  /** Lists its catalog again once its scope is resolved (a user's Refresh). */
  relist: (reader: AgentModelCatalogReadOperation) => void
}

type Held = AgentModelCatalogRefresh & {
  workspaceId?: string
  end: (bindingRetired?: boolean) => void
}

/** Equivalent requests share one refresh that belongs to no reader. It ends when it finishes, at
 *  on its agent's or workspace's retirement, or with the service; readers only
 *  wait on it, each until its own deadline or cancellation, and never extend or end it. */
export function createAgentModelCatalogRefreshes(context: {
  deps: AgentModelCatalogServiceDeps
  lifetime: AbortSignal
  admission: AgentModelCatalogAdmission
  bindings: Map<string, AgentModelCatalogBinding>
  requestKey: (params: AgentModelCatalogReadParams) => string
  tasks: Set<Promise<unknown>>
}) {
  const { deps, lifetime, admission, bindings, requestKey, tasks } = context
  const refreshes = new Map<string, Held>()
  const start = (key: string, launch: AgentModelCatalogLaunch): Held => {
    const { agent } = launch
    const retirement = deps.store.retirementRevision(agent)
    const ended = new AbortController()
    // Scope work belongs to the host, independent of reader deadlines.
    const signal = AbortSignal.any([lifetime, ended.signal, deps.store.retirements.signal(agent)])
    const current = (): boolean =>
      !signal.aborted &&
      !held.invalidated?.aborted &&
      deps.store.retirementRevision(agent) === retirement
    const gone = new Promise<null>((resolve) => {
      signal.addEventListener('abort', () => resolve(null), { once: true })
    })
    // Every stage settles as nothing the moment the refresh ends, whatever I/O is still running.
    const bounded = <T>(work: Promise<T | null>): Promise<T | null> =>
      Promise.race([
        work.then(
          (value) => (current() ? value : null),
          () => null
        ),
        gone
      ])
    const listing = Promise.withResolvers<void>()
    const defaults = Promise.withResolvers<void>()
    const inputsChecked = Promise.withResolvers<void>()
    void Promise.all([listing.promise, defaults.promise]).then(() => inputsChecked.resolve())
    const targets = new Set<string>()
    const holders = new Set<AbortSignal>()
    let register: ((holder?: AbortSignal) => void) | undefined
    let demand: ((model: string) => void) | undefined
    let projecting: Promise<void> | undefined
    let relisting = false
    let resolvedFingerprint: string | undefined
    let resolvedUnavailable: AgentSessionUnavailable | undefined
    let runFinished = false
    const pendingRelists: AgentModelCatalogReadOperation[] = []
    const observeRelistReaders = (
      readers: readonly AgentModelCatalogReadOperation[],
      priorFlight?: InFlightListing,
      activeFlight?: InFlightListing,
      unavailable?: AgentSessionUnavailable
    ): void => {
      if (!activeFlight) {
        for (const reader of readers) {
          recordModelCatalogRelist(
            agent,
            'none',
            unavailable
              ? unavailableRelistOutcome(unavailable)
              : reader.signal.aborted || !current()
                ? 'stopped'
                : 'not_started'
          )
        }
        return
      }
      const joinedExisting = priorFlight !== undefined && activeFlight === priorFlight
      readers.forEach((_reader, index) => {
        const started = joinedExisting || index > 0 ? 'joined' : 'new'
        void activeFlight.outcome.then((outcome) =>
          recordModelCatalogRelist(agent, started, outcome)
        )
      })
    }
    const flushPendingRelists = (
      priorFlight?: InFlightListing,
      activeFlight?: InFlightListing,
      unavailable?: AgentSessionUnavailable
    ): void => {
      if (pendingRelists.length > 0) {
        observeRelistReaders(pendingRelists.splice(0), priorFlight, activeFlight, unavailable)
      }
    }
    const end = (bindingRetired = false): void => {
      // A context refresh starts before the host knows whether any listing inputs changed.
      // While its binding survives, the listing itself tells waiting readers if it was invalidated.
      if (bindingRetired || resolvedFingerprint === undefined) {
        held.invalidated = ended.signal
      }
      ended.abort()
    }
    const run = async (): Promise<void> => {
      const facts = await bounded(resolveAgentModelCatalogAccount(deps, launch, current))
      if (!facts) {
        return
      }
      const { record, scoped, workspacePath, folder, base, probeHome } = facts
      const bound: AgentModelCatalogBinding = {
        identity: launch.identity,
        agent,
        legacy: launch.legacy,
        local: !record || record.location.executionHostId === 'local',
        workspaceId: record?.location.workspaceId,
        current: () => !lifetime.aborted && deps.store.retirementRevision(agent) === retirement,
        fingerprint: base,
        base,
        exact: false,
        folder,
        workspacePath,
        // A workspace that was named but cannot be inspected here may pick its own model.
        keepDefault: workspacePath === undefined || agentModelCatalogDefaultFollowsAccount(agent)
      }
      // Prewarm proves the selected account before command/folder resolution can finish.
      if (
        independentAgentModelCatalog(agent) &&
        !scoped &&
        workspacePath === undefined &&
        !launch.legacy &&
        !launch.passive
      ) {
        bindAgentModelCatalogScope(bindings, launch.bindingKey, bound, requestKey, true)
      }
      // The folder's own settings, read alongside discovery; they only ever describe this binding.
      bound.projecting = bounded(
        agentModelCatalogListedDefault(deps, agent, workspacePath, probeHome)
      ).then((keepDefault) => {
        if (keepDefault !== null) {
          bound.keepDefault = keepDefault
        }
        bound.projecting = undefined
      })
      projecting = bound.projecting
      void projecting.finally(defaults.resolve)
      const scopeParams = {
        agent,
        // A newer lookup can supersede the probe without changing the reader's catalog.
        onSuperseded: (fingerprint: string) => {
          if (!launch.passive && deps.store.probeDue(fingerprint)) {
            end()
            return
          }
          bound.fingerprint = fingerprint
          bindAgentModelCatalogScope(bindings, launch.bindingKey, bound, requestKey, true)
        },
        workspacePath: folder ?? workspacePath,
        savedOnly: launch.passive,
        legacy: launch.legacy
      }
      const scope = await bounded(
        resolveAgentModelCatalogScope(
          deps,
          { ...scopeParams, relistRequested: () => relisting, onRecover: inputsChecked.resolve },
          scoped,
          base,
          probeHome,
          current,
          { current, signal }
        )
      )
      if (!scope) {
        return
      }
      const { fingerprint, exact, resolved, cwd, unavailable } = scope
      resolvedFingerprint = fingerprint
      Object.assign(bound, { fingerprint, exact, cwd, withPublished: resolved?.withPublished })
      bindAgentModelCatalogScope(bindings, launch.bindingKey, bound, requestKey)
      if (unavailable) {
        resolvedUnavailable = unavailable
        flushPendingRelists(undefined, undefined, unavailable)
        return
      }
      const priorFlight = relisting ? deps.store.listingFlight(fingerprint) : undefined
      if (relisting) {
        deps.store.relistScope(fingerprint)
      }
      const probe = deps.probes?.[agent]
      let completion: Promise<AgentModelCatalogEntry | null> | undefined
      if (
        !launch.passive &&
        (exact || !agentModelCatalogReleasedOwner(scoped)) &&
        probe &&
        probeHome
      ) {
        const accountAdmission = admission.forAccount(
          agentModelCatalogFingerprint({ agent, accountHome: probeHome, wslDistro: null })
        )
        const lister = scopedAgentModelCatalogLister({
          legacy: launch.legacy,
          signal: lifetime,
          resolved,
          probe,
          probeHome,
          workspacePath: cwd ?? folder
        })
        const attach = (holder: AbortSignal) => {
          if (holder.aborted || !current()) {
            return
          }
          completion = deps.store.refresh(
            fingerprint,
            agent,
            (selected, owner, publish) => {
              if (agent === 'dsh' && publish && resolved?.inputStamp) {
                publish.priorOnFallback = () => {
                  const prior = deps.store.observation(fingerprint)
                  if (!prior || prior.inputStamp !== resolved.inputStamp) {
                    return undefined
                  }
                  if (!prior.startupFallback) {
                    return prior.verifiedAt === undefined ? undefined : prior.models
                  }
                  if (relisting) {
                    return undefined
                  }
                  const demanded = publish.demanded?.()
                  return demanded?.size
                    ? prior.models.filter((row) => !demanded.has(row.id))
                    : prior.models
                }
              }
              const task = lister(selected, owner, publish)
              tasks.add(task)
              void task.finally(() => tasks.delete(task)).catch(() => {})
              return task
            },
            { signal: holder, lifetime, admission: accountAdmission }
          )
          held.invalidated = deps.store.listingInvalidation(fingerprint)
        }
        register = (holder) => {
          if (!current()) {
            return
          }
          if (deps.store.isListing(fingerprint)) {
            if (holder) {
              attach(holder)
            } else {
              for (const live of holders) {
                attach(live)
              }
            }
          } else if (
            deps.store.probeDue(fingerprint) ||
            [...targets].some((model) => deps.store.efforts.due(fingerprint, model))
          ) {
            for (const live of holders) {
              attach(live)
            }
            for (const model of targets) {
              deps.store.efforts.demand(fingerprint, model)
            }
          }
        }
        demand = (model) => {
          if (!deps.store.isListing(fingerprint)) {
            register?.()
          } else {
            deps.store.efforts.demand(fingerprint, model)
          }
        }
        register()
      }
      flushPendingRelists(priorFlight, deps.store.listingFlight(fingerprint))
      listing.resolve()
      if (launch.passive) {
        await bound.projecting
      } else {
        // Readers can leave while current discovery continues.
        const seeded = Promise.resolve(completion).then((entry) => {
          if (entry !== null && bound.current() && !held.invalidated?.aborted) {
            seedAccountList(deps, scope, agent)
          }
        })
        await bounded(seeded)
      }
    }
    const held: Held = {
      current: () => current() && refreshes.get(key) === held,
      hold: (reader) => {
        if (reader.signal.aborted) {
          return
        }
        const released = new AbortController()
        const timer =
          reader.deadline === undefined
            ? undefined
            : setTimeout(() => released.abort(), Math.max(0, reader.deadline - Date.now()))
        const holder = AbortSignal.any([signal, reader.signal, released.signal])
        const leave = () => {
          clearTimeout(timer)
          holders.delete(holder)
        }
        holders.add(holder)
        holder.addEventListener('abort', leave, { once: true })
        register?.(holder)
      },
      listing: listing.promise,
      inputsChecked: inputsChecked.promise,
      defaults: defaults.promise,
      done: Promise.resolve(),
      want: (model) => {
        if (model && !targets.has(model)) {
          targets.add(model)
          demand?.(model)
        }
      },
      relist: (reader) => {
        relisting = true
        if (resolvedFingerprint === undefined && !runFinished) {
          held.hold(reader)
          pendingRelists.push(reader)
          return
        }
        if (resolvedFingerprint === undefined || !current()) {
          observeRelistReaders([reader])
          return
        }
        const priorFlight = deps.store.listingFlight(resolvedFingerprint)
        deps.store.relistScope(resolvedFingerprint)
        held.hold(reader)
        register?.()
        observeRelistReaders(
          [reader],
          priorFlight,
          deps.store.listingFlight(resolvedFingerprint),
          resolvedUnavailable
        )
      },
      workspaceId: launch.records.record?.location.workspaceId,
      end
    }
    refreshes.set(key, held)
    held.done = run()
      .catch(() => {})
      .finally(() => {
        runFinished = true
        flushPendingRelists()
        listing.resolve()
      })
    // The folder's settings may still arrive after the listing ends.
    const settled = held.done
      .then(() => projecting)
      .finally(() => {
        ended.abort()
        defaults.resolve()
        if (refreshes.get(key) === held) {
          refreshes.delete(key)
        }
      })
    tasks.add(settled)
    void settled.finally(() => tasks.delete(settled))
    return held
  }
  return {
    /** Joins the running refresh for this request, or starts one; joining changes nothing. */
    join(key: string, launch: AgentModelCatalogLaunch): AgentModelCatalogRefresh {
      const running = refreshes.get(key)
      return running?.current() ? running : start(key, launch)
    },
    pending: (key: string): boolean => refreshes.get(key)?.current() === true,
    /** A workspace's folder or command context changed: its refreshes (all, without one) end. */
    retire(workspaceId?: string): void {
      for (const held of refreshes.values()) {
        if (workspaceId === undefined || held.workspaceId === workspaceId) {
          held.end(workspaceId !== undefined)
        }
      }
    }
  }
}

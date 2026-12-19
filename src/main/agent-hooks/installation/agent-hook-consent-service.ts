import { randomUUID } from 'node:crypto'
import {
  AGENT_HOOK_CONSENT_ACTIVE,
  AGENT_HOOK_CONSENT_TARGETS,
  isAgentHookConsentProfile,
  isAgentHookConsentTarget,
  isPluginAgentHookConsentTarget,
  type AgentHookConsentTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import {
  agentHookConsentAnswerRequestSchema,
  agentHookConsentContextSchema,
  isChoiceAllowedForConsentSurface,
  type AgentHookConsentAnswerRequest,
  type AgentHookConsentAnswerResult,
  type AgentHookConsentContext,
  type AgentHookConsentError,
  type AgentHookConsentOfferResult,
  type AgentHookConsentReadResult,
  type AgentHookConsentSnapshot
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent-contract'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { Store } from '../../persistence/loading-store/store'
import { profileStateWriterFailureOutcome } from '../../persistence/profile-state/writer/profile-state-writer-errors'
import { demandPendingAgentHookBirthProof } from './agent-hook-birth-proof'
import {
  detectSiblingPresence,
  executeConsentAction,
  hasInvalidStoredConsent,
  isConsentQuestionOpen,
  listUndecidedEnabledTargets,
  planConsentAnswer,
  readConsentState,
  resolveConsentDeps,
  type ConsentExecutionDeps
} from './agent-hook-consent-execution'
import { resolveAgentHookConsentDisplayPath } from './agent-hook-consent-offer'

export type AgentHookConsentStore = Pick<
  Store,
  'getSettings' | 'updateSettingsAndFlush' | 'verifyPersistedRevision'
>
export type AgentHookConsentServiceOptions = ConsentExecutionDeps & { active?: boolean }

const err = (stage: AgentHookConsentError['stage'], code: AgentHookConsentError['code']) => ({
  status: 'error' as const,
  error: { stage, code }
})

const stale = (snapshot: AgentHookConsentSnapshot): AgentHookConsentAnswerResult => ({
  status: 'stale',
  snapshot,
  rows: []
})

export class AgentHookConsentService {
  private readonly active: boolean
  private readonly deps: ConsentExecutionDeps
  private readonly queue = new Map<string, Promise<void>>()
  private readonly dismissed = new Set<AgentHookConsentTarget>()
  private readonly liveOffers = new Set<AgentHookConsentTarget>()
  private revCache: { key: string; rev: string } | null = null
  private reportedInvalid: { prompt: unknown; consent: unknown } | null = null
  private generation = 0
  private uncertain = false

  constructor(
    private readonly store: AgentHookConsentStore,
    opts: AgentHookConsentServiceOptions = {}
  ) {
    this.active = opts.active ?? AGENT_HOOK_CONSENT_ACTIVE
    this.deps = resolveConsentDeps(() => this.store.getSettings(), this.active, opts)
  }

  private snapshot(s: GlobalSettings) {
    const state = readConsentState(s, this.generation)
    if (!this.revCache || this.revCache.key !== state.key) {
      this.revCache = { key: state.key, rev: randomUUID() }
      this.liveOffers.clear()
    }
    return {
      snapshot: { ...state.fields, revision: this.revCache.rev },
      persistedKey: state.persistedKey
    }
  }

  private async runActive<T>(
    run: (s: GlobalSettings, snapshot: AgentHookConsentSnapshot, prior: string) => Promise<T> | T,
    ctx?: AgentHookConsentContext,
    agent?: AgentHookConsentTarget
  ): Promise<T | { status: 'inactive' } | { status: 'error'; error: AgentHookConsentError }> {
    const proof = demandPendingAgentHookBirthProof()
    if (proof) {
      await proof
    }
    return runKeyedSerializedOperation(this.queue, 'consent', async () => {
      if (this.uncertain) {
        try {
          await this.store.verifyPersistedRevision()
          this.uncertain = false
          this.revCache = null
        } catch (error) {
          this.deps.onError?.('consent_read', error, ctx, agent)
          return err('consent_read', 'unavailable')
        }
      }
      let s: GlobalSettings
      try {
        s = this.store.getSettings()
      } catch (error) {
        this.deps.onError?.('consent_read', error, ctx, agent)
        return err('consent_read', 'read_failed')
      }
      if (!isAgentHookConsentProfile(s, this.active)) {
        return { status: 'inactive' as const }
      }
      if (hasInvalidStoredConsent(s)) {
        if (
          !this.reportedInvalid ||
          !Object.is(this.reportedInvalid.prompt, s.agentHookPrompt) ||
          !Object.is(this.reportedInvalid.consent, s.agentHookConsent)
        ) {
          this.reportedInvalid = { prompt: s.agentHookPrompt, consent: s.agentHookConsent }
          this.deps.onError?.('consent_read', new SyntaxError('invalid_consent_data'), ctx, agent)
        }
      } else {
        this.reportedInvalid = null
      }
      const { snapshot, persistedKey } = this.snapshot(s)
      return run(s, snapshot, persistedKey)
    })
  }

  read(): Promise<AgentHookConsentReadResult> {
    return this.active
      ? this.runActive((_s, snapshot) => ({ status: 'active' as const, snapshot }))
      : Promise.resolve({ status: 'inactive' })
  }

  async offer(
    agent: AgentHookConsentTarget,
    ctx?: AgentHookConsentContext
  ): Promise<AgentHookConsentOfferResult> {
    if (!this.active) {
      return { status: 'inactive' }
    }
    if (
      !isAgentHookConsentTarget(agent) ||
      (ctx && !agentHookConsentContextSchema.safeParse(ctx).success)
    ) {
      return err('consent_read', 'invalid_request')
    }
    let detected: { rev: string; found: AgentHookConsentTarget[] } | null = null
    for (let tries = 0; ; tries++) {
      const step = await this.runActive(
        async (s, snapshot) => {
          if (!isConsentQuestionOpen(s, agent, this.dismissed)) {
            return { status: 'closed' as const, ask: false as const, snapshot }
          }
          const siblings = listUndecidedEnabledTargets(s, AGENT_HOOK_CONSENT_TARGETS, agent)
          if (tries < 2 && siblings.length > 0 && detected?.rev !== snapshot.revision) {
            return { status: 'detect' as const, s, rev: snapshot.revision, siblings }
          }
          const configPath = await resolveAgentHookConsentDisplayPath(agent, s).catch((error) => {
            this.deps.onError?.('consent_read', error, ctx, agent)
            return null
          })
          if (configPath === null) {
            return err('consent_read', 'read_failed')
          }
          this.liveOffers.add(agent)
          const found = detected?.rev === snapshot.revision ? detected.found : []
          return {
            status: 'offer' as const,
            ask: true as const,
            agent,
            agents: [agent, ...found],
            configPath,
            revision: snapshot.revision,
            snapshot
          }
        },
        ctx,
        agent
      )
      if (step.status !== 'detect') {
        return step
      }
      detected = {
        rev: step.rev,
        found: await detectSiblingPresence(step.siblings, step.s, this.deps, ctx, agent)
      }
    }
  }

  answer(request: AgentHookConsentAnswerRequest): Promise<AgentHookConsentAnswerResult> {
    if (!this.active) {
      return Promise.resolve({ status: 'inactive' })
    }
    const parsed = agentHookConsentAnswerRequestSchema.safeParse(request)
    if (
      !parsed.success ||
      !isChoiceAllowedForConsentSurface(parsed.data.choice, parsed.data.context.surface) ||
      (parsed.data.choice === 'settings_remove' &&
        isPluginAgentHookConsentTarget(parsed.data.agent))
    ) {
      return Promise.resolve(err('consent_write', 'invalid_request'))
    }
    const req = parsed.data
    return this.runActive(
      async (cur, snap, prior) => {
        const planned =
          snap.revision === req.revision
            ? planConsentAnswer(cur, req, this.active, this.dismissed)
            : null
        if (!planned) {
          return stale(snap)
        }
        const observed =
          req.context.surface !== 'settings' && this.liveOffers.has(req.agent)
            ? req.agent
            : undefined
        let next = cur
        if (planned.patch) {
          let accepted = false
          try {
            next = await this.store.updateSettingsAndFlush(planned.patch, {
              notifyListeners: true,
              shouldUpdate: (live) => {
                accepted =
                  isAgentHookConsentProfile(live, this.active) &&
                  this.snapshot(live).snapshot.revision === req.revision
                return accepted
              }
            })
          } catch (error) {
            this.revCache = null
            this.liveOffers.clear()
            if (
              profileStateWriterFailureOutcome(error) === 'indeterminate' ||
              this.snapshot(this.store.getSettings()).persistedKey !== prior
            ) {
              this.uncertain = true
            }
            this.deps.onError?.('consent_write', error, req.context, req.agent)
            return err('consent_write', 'write_failed')
          }
          if (!accepted) {
            return stale(this.snapshot(next).snapshot)
          }
        }
        if (req.choice === 'dismiss') {
          this.dismissed.add(req.agent)
        } else {
          this.dismissed.delete(req.agent)
        }
        this.generation += 1
        const rows = await executeConsentAction(
          () => this.store.getSettings(),
          req,
          next,
          this.active,
          observed,
          this.deps
        )
        return {
          status: 'answered' as const,
          choice: req.choice,
          agent: req.agent,
          snapshot: this.snapshot(this.store.getSettings()).snapshot,
          rows
        }
      },
      req.context,
      req.agent
    )
  }
}

const servicesByStore = new WeakMap<AgentHookConsentStore, AgentHookConsentService>()

export function getAgentHookConsentService(store: AgentHookConsentStore): AgentHookConsentService {
  let service = servicesByStore.get(store)
  if (!service) {
    service = new AgentHookConsentService(store)
    servicesByStore.set(store, service)
  }
  return service
}

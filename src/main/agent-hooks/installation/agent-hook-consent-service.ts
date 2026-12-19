import { randomUUID } from 'node:crypto'
import {
  AGENT_HOOK_CONSENT_ACTIVE,
  isAgentHookConsentProfile,
  isAgentHookConsentTarget,
  type AgentHookConsentTarget
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent'
import {
  agentHookConsentAnswerRequestSchema,
  agentHookConsentContextSchema,
  isChoiceAllowedForConsentSurface,
  type AgentHookConsentAnswerRequest,
  type AgentHookConsentAnswerResult,
  type AgentHookConsentContext,
  type AgentHookConsentOfferResult,
  type AgentHookConsentReadResult,
  type AgentHookConsentSnapshot
} from '../../../shared/agent-hook-listener/configuration/agent-hook-consent-contract'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { profileStateWriterFailureOutcome } from '../../persistence/profile-state/writer/profile-state-writer-errors'
import {
  ensureAgentHookBirthProof,
  pendingAgentHookBirthProof,
  type BirthProofStore
} from './agent-hook-birth-proof'
import {
  buildConsentSnapshot,
  consentError as err,
  consentSnapshotKey,
  executeConsentInstall,
  executeConsentRemoval,
  isConsentQuestionOpen,
  listUndecidedEnabledTargets,
  persistedConsentKey,
  planConsentAnswer,
  type ConsentExecutionDeps
} from './agent-hook-consent-execution'
import { resolveAgentHookConsentDisplayPath } from './agent-hook-consent-offer'
import { detectLocalTuiAgentCliPresence } from './local-agent-cli-presence'

export type AgentHookConsentStore = BirthProofStore & {
  getSettings: () => GlobalSettings
  updateSettingsAndFlush: (
    updates: Partial<GlobalSettings>,
    options?: {
      notifyListeners?: boolean
      originWebContentsId?: number
      shouldUpdate?: (current: GlobalSettings) => boolean
    }
  ) => Promise<GlobalSettings>
  verifyPersistedRevision: () => Promise<void>
}

export type AgentHookConsentServiceOptions = ConsentExecutionDeps & { active?: boolean }

export class AgentHookConsentService {
  private readonly active: boolean
  private readonly queue = new Map<string, Promise<void>>()
  private readonly dismissed = new Set<AgentHookConsentTarget>()
  private readonly failedRemoves = new Set<AgentHookConsentTarget>()
  private revCache: { key: string; rev: string } | null = null
  private generation = 0
  private uncertain = false

  constructor(
    private readonly store: AgentHookConsentStore,
    private readonly opts: AgentHookConsentServiceOptions = {}
  ) {
    this.active = opts.active ?? AGENT_HOOK_CONSENT_ACTIVE
  }

  private run<T>(op: () => Promise<T>): Promise<T> {
    return runKeyedSerializedOperation(this.queue, 'consent', op)
  }

  private async waitBirthProof(): Promise<void> {
    const proof =
      pendingAgentHookBirthProof() ??
      (this.active && AGENT_HOOK_CONSENT_ACTIVE ? ensureAgentHookBirthProof(this.store) : null)
    if (proof) {
      await proof
    }
  }

  private snapshot(s: GlobalSettings): AgentHookConsentSnapshot {
    const { key, disabledAgents } = consentSnapshotKey(s, this.generation, this.dismissed)
    if (!this.revCache || this.revCache.key !== key) {
      this.revCache = { key, rev: randomUUID() }
    }
    return buildConsentSnapshot(s, this.revCache.rev, disabledAgents)
  }

  private async loadActive(ctx?: AgentHookConsentContext, agent?: AgentHookConsentTarget) {
    if (this.uncertain) {
      try {
        await this.store.verifyPersistedRevision()
        this.uncertain = false
        this.revCache = null
      } catch (error) {
        this.opts.onError?.('consent_read', error, ctx, agent)
        return null
      }
    }
    const settings = this.store.getSettings()
    return isAgentHookConsentProfile(settings, this.active) ? settings : false
  }

  async read(): Promise<AgentHookConsentReadResult> {
    if (!this.active) {
      return { status: 'inactive' }
    }
    await this.waitBirthProof()
    return this.run(async () => {
      const s = await this.loadActive()
      return s === false
        ? { status: 'inactive' }
        : s === null
          ? err('consent_read', 'unavailable')
          : { status: 'active', snapshot: this.snapshot(s) }
    })
  }

  private inspectOffer(
    agent: AgentHookConsentTarget,
    ctx?: AgentHookConsentContext
  ): Promise<
    | { kind: 'done'; result: AgentHookConsentOfferResult }
    | { kind: 'open'; s: GlobalSettings; snap: AgentHookConsentSnapshot; configPath: string }
  > {
    return this.run(async () => {
      const s = await this.loadActive(ctx, agent)
      if (s === false || s === null) {
        return {
          kind: 'done',
          result: s === false ? { status: 'inactive' } : err('consent_read', 'unavailable')
        }
      }
      const snap = this.snapshot(s)
      if (!isConsentQuestionOpen(s, agent, this.dismissed)) {
        return { kind: 'done', result: { status: 'closed', ask: false, snapshot: snap } }
      }
      try {
        return { kind: 'open', s, snap, configPath: resolveAgentHookConsentDisplayPath(agent, s) }
      } catch (error) {
        this.opts.onError?.('consent_read', error, ctx, agent)
        return { kind: 'done', result: err('consent_read', 'read_failed') }
      }
    })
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
    await this.waitBirthProof()
    const first = await this.inspectOffer(agent, ctx)
    if (first.kind === 'done') {
      return first.result
    }
    const siblings = listUndecidedEnabledTargets(first.s, undefined, agent)
    let found: AgentHookConsentTarget[] = []
    if (siblings.length > 0) {
      try {
        const detect = this.opts.detectPresence ?? detectLocalTuiAgentCliPresence
        const presence = await detect(siblings, first.s, { shouldHydrateShellPath: false })
        found = siblings.filter((t) => presence[t]?.state === 'found')
      } catch (error) {
        this.opts.onError?.('presence', error, ctx, agent)
      }
    }
    const second = await this.inspectOffer(agent, ctx)
    if (second.kind === 'done') {
      return second.result
    }
    const kept =
      second.snap.revision === first.snap.revision
        ? found
        : listUndecidedEnabledTargets(second.s, found)
    return {
      status: 'offer',
      ask: true,
      agent,
      agents: [agent, ...kept],
      configPath: second.configPath,
      revision: second.snap.revision,
      snapshot: second.snap
    }
  }

  async answer(request: AgentHookConsentAnswerRequest): Promise<AgentHookConsentAnswerResult> {
    if (!this.active) {
      return { status: 'inactive' }
    }
    const parsed = agentHookConsentAnswerRequestSchema.safeParse(request)
    if (
      !parsed.success ||
      !isChoiceAllowedForConsentSurface(parsed.data.choice, parsed.data.context.surface)
    ) {
      return err('consent_write', 'invalid_request')
    }
    await this.waitBirthProof()
    return this.run(() => this.applyAnswer(parsed.data))
  }

  private async applyAnswer(
    req: AgentHookConsentAnswerRequest
  ): Promise<AgentHookConsentAnswerResult> {
    const cur = await this.loadActive(req.context, req.agent)
    if (cur === false || cur === null) {
      return cur === false ? { status: 'inactive' } : err('consent_read', 'unavailable')
    }
    const snap = this.snapshot(cur)
    if (snap.revision !== req.revision) {
      return { status: 'stale', snapshot: snap, rows: [] }
    }
    const { choice, agent } = req
    if (choice === 'dismiss') {
      if (!isConsentQuestionOpen(cur, agent, this.dismissed)) {
        return { status: 'stale', snapshot: snap, rows: [] }
      }
      this.dismissed.add(agent)
      this.generation += 1
      this.revCache = null
      return { status: 'answered', choice, agent, snapshot: this.snapshot(cur), rows: [] }
    }
    const planned = planConsentAnswer(cur, req, this.active, this.dismissed, this.failedRemoves)
    if (!planned) {
      return { status: 'stale', snapshot: snap, rows: [] }
    }
    let next = cur
    if (planned.patch) {
      const prior = persistedConsentKey(cur)
      let accepted = false
      try {
        next = await this.store.updateSettingsAndFlush(planned.patch, {
          notifyListeners: true,
          shouldUpdate: (live) => {
            accepted =
              isAgentHookConsentProfile(live, this.active) &&
              this.snapshot(live).revision === req.revision &&
              planned.ok(live)
            return accepted
          }
        })
      } catch (error) {
        this.revCache = null
        if (
          profileStateWriterFailureOutcome(error) === 'indeterminate' ||
          persistedConsentKey(this.store.getSettings()) !== prior
        ) {
          this.uncertain = true
        }
        this.opts.onError?.('consent_write', error, req.context, agent)
        return err('consent_write', 'write_failed')
      }
      if (!accepted) {
        return { status: 'stale', snapshot: this.snapshot(next), rows: [] }
      }
    }
    this.generation += 1
    this.revCache = null
    this.dismissed.delete(agent)
    if (choice === 'install') {
      this.failedRemoves.delete(agent)
    }
    const rows =
      choice === 'dont_ask_again'
        ? []
        : choice === 'settings_remove'
          ? await executeConsentRemoval(agent, next, this.active, this.opts)
          : await executeConsentInstall(
              () => this.store.getSettings(),
              req,
              next,
              choice === 'install_all',
              this.active,
              this.opts
            )
    if (choice === 'settings_remove') {
      if (rows.some((r) => r.state === 'error' || r.managedHooksPresent)) {
        this.failedRemoves.add(agent)
      } else {
        this.failedRemoves.delete(agent)
      }
    }
    return {
      status: 'answered',
      choice,
      agent,
      snapshot: this.snapshot(this.store.getSettings()),
      rows
    }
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

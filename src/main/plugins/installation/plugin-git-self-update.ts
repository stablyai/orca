import { randomUUID } from 'node:crypto'
import { valid } from 'semver'
import { pluginUpdateGrowsAccess } from '../../../shared/plugins/approval/plugin-update-access-growth'
import type { PluginGitUpdateReview } from '../../../shared/plugins/installation/plugin-git-update-review'
import { PLUGIN_COMMIT_PATTERN } from '../../../shared/plugins/installation/plugin-install-lockfile'
import type {
  PluginSelfUpdateCheck,
  PluginSelfUpdateRequest,
  PluginSelfUpdateSourceFilter
} from '../../../shared/plugins/workers/plugin-host-api-self-update'
import {
  installCatalogReleaseWithApproval,
  readPreviewAccessGrowth
} from '../catalog/plugin-update-approval'
import { getUserPluginsDir } from '../discovery/plugin-discovery'
import type { PluginService } from '../plugin-service'
import { PLUGIN_INSTALL_CANDIDATE_CHANGED } from './plugin-install-publication'
import { readPluginLockfile } from './plugin-install-lockfile-store'
import { teamAllowsPluginInstallSource } from './plugin-team-install-policy'
import {
  disposeGitUpdateCandidate,
  gitUpdateReviewPayload,
  identifyGitUpdate,
  matchesGitUpdateCandidate,
  stageGitUpdateCandidate,
  type GitEntry
} from './plugin-git-update-candidate'
import {
  activeGitInstall,
  gitUpdateTags,
  isGitEntry,
  matchesGitUpdateSource,
  sameInstall
} from './plugin-git-update-source'
import {
  PluginGitUpdateReceipts,
  type GitUpdateTicket,
  type HeldGitUpdateReview
} from './plugin-git-update-receipts'

const TICKET_TTL_MS = 10 * 60_000
const changed = { status: 'changed' } as const
const busy = { status: 'busy' } as const

type SelfUpdateService = Pick<
  PluginService,
  'options' | 'findApprovedPlugin' | 'findValidPlugin' | 'refresh'
>

/** One instance per desktop profile. No target, Git source, or review approval comes from a panel. */
export class PluginGitSelfUpdater {
  private readonly pluginsDir: string
  private readonly tickets = new Map<string, GitUpdateTicket>()
  private readonly reviews = new Map<string, HeldGitUpdateReview>()
  private readonly inFlight = new Set<string>()
  private readonly receipts = new PluginGitUpdateReceipts()

  constructor(
    private readonly options: {
      service: SelfUpdateService
      isCurrentWindow: (owner: number) => boolean
      approve: (
        pluginKey: string,
        fingerprint: string,
        stillApplies: () => boolean
      ) => Promise<void>
    }
  ) {
    this.pluginsDir = getUserPluginsDir(options.service.options.userDataPath)
  }

  async check(
    pluginKey: string,
    owner: number,
    requireSource?: PluginSelfUpdateSourceFilter
  ): Promise<PluginSelfUpdateCheck> {
    return this.run(pluginKey, async (): Promise<PluginSelfUpdateCheck> => {
      const entry = (await readPluginLockfile(this.pluginsDir)).plugins[pluginKey]
      if (!isGitEntry(entry) || !this.activeInstall(entry, owner) || !valid(entry.version)) {
        return { status: 'unsupported' }
      }
      const currentVersion = entry.version
      if (requireSource && !matchesGitUpdateSource(entry.source, requireSource)) {
        return { status: 'source-mismatch', currentVersion }
      }
      const review = this.reviews.get(pluginKey)
      if (
        review?.ticket.owner === owner &&
        this.isLive(review.ticket) &&
        sameInstall(entry, review.ticket.previous)
      ) {
        return {
          status: 'review-required',
          currentVersion,
          version: review.payload.preview.manifest.version,
          sourceTags: gitUpdateTags(entry, review.ticket.candidate.ref)
        }
      }
      if (PLUGIN_COMMIT_PATTERN.test(entry.source.ref)) {
        return { status: 'pinned', currentVersion }
      }
      const lastUpdate = this.receipts.read(pluginKey, entry.contentHash, owner)
      const candidate = await stageGitUpdateCandidate(this.options.service, entry).catch(
        (error: unknown) => {
          if (!lastUpdate) {
            throw error
          }
          return { status: 'check-failed' as const, currentVersion, lastUpdate }
        }
      )
      if (!candidate || 'status' in candidate) {
        // Why: Settings or the CLI can replace the install while Git runs, outside this queue.
        if (!(await this.matchesInstalled(entry, owner))) {
          return busy
        }
        if (candidate) {
          return candidate
        }
        this.tickets.delete(pluginKey)
        return { status: 'up-to-date', currentVersion, lastUpdate }
      }
      try {
        if (!(await this.matchesInstalled(entry, owner))) {
          return busy
        }
        const identity = identifyGitUpdate(candidate)
        const existing = this.tickets.get(pluginKey)
        const candidateId =
          existing?.owner === owner &&
          this.isLive(existing) &&
          sameInstall(existing.previous, entry) &&
          matchesGitUpdateCandidate(existing.candidate, candidate)
            ? existing.candidateId
            : randomUUID()
        this.tickets.set(pluginKey, {
          owner,
          candidateId,
          expiresAt: Date.now() + TICKET_TTL_MS,
          previous: entry,
          candidate: identity
        })
        return {
          status: 'available',
          currentVersion,
          version: candidate.manifest.version,
          candidateId,
          sourceTags: gitUpdateTags(entry, identity.ref),
          lastUpdate
        }
      } finally {
        await disposeGitUpdateCandidate(candidate)
      }
    })
  }

  request(
    pluginKey: string,
    owner: number,
    candidateId: string,
    openReview: (review: PluginGitUpdateReview) => void
  ): Promise<PluginSelfUpdateRequest> {
    return this.run(pluginKey, async () => {
      const ticket = this.tickets.get(pluginKey)
      if (!ticket || ticket.owner !== owner || ticket.candidateId !== candidateId) {
        return changed
      }
      const review = this.reviews.get(pluginKey)
      if (
        review &&
        this.isLive(review.ticket) &&
        (await this.matchesInstalled(review.ticket.previous, owner))
      ) {
        if (review.ticket.candidateId !== candidateId) {
          return busy
        }
        openReview(review.payload)
        return { status: 'review-required' }
      }
      this.reviews.delete(pluginKey)
      return this.receipts.settle(ticket, () => this.apply(ticket, openReview))
    })
  }

  async decide(
    owner: number,
    reviewId: string,
    approve: boolean
  ): Promise<PluginSelfUpdateRequest | { status: 'cancelled' }> {
    for (const [pluginKey, review] of this.reviews) {
      if (review.payload.reviewId === reviewId && review.ticket.owner === owner) {
        return this.run(pluginKey, async () => {
          this.reviews.delete(pluginKey)
          this.dropTicket(review.ticket)
          return this.receipts.settle(review.ticket, async () =>
            approve ? this.apply(review.ticket) : { status: 'cancelled' as const }
          )
        })
      }
    }
    return changed
  }

  private async apply(
    ticket: GitUpdateTicket,
    openReview?: (review: PluginGitUpdateReview) => void
  ): Promise<PluginSelfUpdateRequest> {
    const { previous, owner } = ticket
    const { pluginKey } = previous
    if (!this.isLive(ticket) || !(await this.matchesInstalled(previous, owner))) {
      this.dropTicket(ticket)
      return changed
    }
    const candidate = await stageGitUpdateCandidate(
      this.options.service,
      previous,
      ticket.candidate
    )
    if (!candidate) {
      this.dropTicket(ticket)
      return changed
    }
    try {
      const installed = this.activeInstall(previous, owner)
      if (!installed || !this.isLive(ticket)) {
        return changed
      }
      const growth = await readPreviewAccessGrowth(installed, candidate)
      if (!(await this.matchesInstalled(previous, owner)) || !this.isLive(ticket)) {
        return changed
      }
      if (openReview && pluginUpdateGrowsAccess(growth)) {
        const payload = gitUpdateReviewPayload(previous, installed.manifest, candidate, growth)
        openReview(payload)
        this.reviews.set(pluginKey, { ticket, payload })
        return { status: 'review-required' }
      }

      this.dropTicket(ticket)
      const { service, approve } = this.options
      const priorConsent = service.options.getPluginConsents()[pluginKey]
      const approveCandidate = (key: string, fingerprint: string): Promise<void> =>
        approve(key, fingerprint, () => {
          const next = service.findValidPlugin(key)
          return (
            this.options.isCurrentWindow(owner) &&
            service.options.isPluginSystemEnabled() &&
            !service.options.getDisabledPlugins().includes(key) &&
            service.options.getPluginConsents()[key] === priorConsent &&
            next?.contentHash === candidate.contentHash &&
            next.consentFingerprint === candidate.consentFingerprint &&
            !next.isDev &&
            !service.options.getPluginKillListEntry?.(key)
          )
        })
      const outcome = await installCatalogReleaseWithApproval({
        pluginKey,
        pluginService: service,
        install: () =>
          candidate.install(
            (current) =>
              this.isLive(ticket) &&
              sameInstall(current, previous) &&
              this.activeInstall(previous, owner) !== null
          ),
        approve: approveCandidate,
        reviewedFingerprint: openReview ? undefined : candidate.consentFingerprint
      })
      if (!outcome.ok) {
        if (outcome.error === PLUGIN_INSTALL_CANDIDATE_CHANGED) {
          return changed
        }
        throw new Error(outcome.error)
      }
      return {
        status: 'updated',
        version: outcome.version,
        ...(outcome.needsReview === false ? {} : { needsReview: true })
      }
    } finally {
      await disposeGitUpdateCandidate(candidate)
    }
  }

  /** A decision on an older review must not drop a ticket a later check issued. */
  private dropTicket(ticket: GitUpdateTicket): void {
    if (this.tickets.get(ticket.previous.pluginKey) === ticket) {
      this.tickets.delete(ticket.previous.pluginKey)
    }
  }

  private activeInstall(previous: GitEntry, owner: number) {
    return teamAllowsPluginInstallSource(previous.source) && this.options.isCurrentWindow(owner)
      ? activeGitInstall(this.options.service, previous)
      : null
  }

  private async matchesInstalled(previous: GitEntry, owner: number): Promise<boolean> {
    const installed = (await readPluginLockfile(this.pluginsDir)).plugins[previous.pluginKey]
    return sameInstall(installed, previous) && this.activeInstall(previous, owner) !== null
  }

  private isLive(ticket: GitUpdateTicket): boolean {
    return Date.now() < ticket.expiresAt && this.options.isCurrentWindow(ticket.owner)
  }

  private async run<T>(pluginKey: string, operation: () => Promise<T>): Promise<T | typeof busy> {
    if (this.inFlight.has(pluginKey)) {
      return busy
    }
    this.inFlight.add(pluginKey)
    try {
      return await operation()
    } finally {
      this.inFlight.delete(pluginKey)
    }
  }
}

import { randomUUID } from 'node:crypto'
import { valid } from 'semver'
import { pluginUpdateGrowsAccess } from '../../../shared/plugins/approval/plugin-update-access-growth'
import type { PluginGitUpdateReview } from '../../../shared/plugins/installation/plugin-git-update-review'
import {
  PLUGIN_COMMIT_PATTERN,
  type PluginLockEntry
} from '../../../shared/plugins/installation/plugin-install-lockfile'
import type {
  PluginSelfUpdateCheck,
  PluginSelfUpdateRequest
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
  matchesGitUpdateCandidate,
  stageGitUpdateCandidate,
  type CandidateIdentity,
  type GitEntry
} from './plugin-git-update-candidate'

type Ticket = {
  owner: number
  candidateId: string
  expiresAt: number
  previous: GitEntry
  candidate: CandidateIdentity
}
type Review = { ticket: Ticket; payload: PluginGitUpdateReview }

const TICKET_TTL_MS = 10 * 60_000
const changed = { status: 'changed' } as const
const busy = { status: 'busy' } as const

function isGitEntry(entry: PluginLockEntry | undefined): entry is GitEntry {
  return entry?.source.kind === 'git'
}

function sameInstall(entry: PluginLockEntry | undefined, previous: GitEntry): boolean {
  return (
    isGitEntry(entry) &&
    entry.pluginKey === previous.pluginKey &&
    entry.contentHash === previous.contentHash &&
    entry.consentFingerprint === previous.consentFingerprint &&
    entry.resolvedCommit === previous.resolvedCommit &&
    entry.source.url === previous.source.url &&
    entry.source.ref === previous.source.ref
  )
}

type SelfUpdateService = Pick<
  PluginService,
  'options' | 'findApprovedPlugin' | 'findValidPlugin' | 'refresh'
>

/** One instance per desktop profile. No target, Git source, or review approval comes from a panel. */
export class PluginGitSelfUpdater {
  private readonly pluginsDir: string
  private readonly tickets = new Map<string, Ticket>()
  private readonly reviews = new Map<string, Review>()
  private readonly inFlight = new Set<string>()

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

  async check(pluginKey: string, owner: number): Promise<PluginSelfUpdateCheck> {
    return this.run(pluginKey, async (): Promise<PluginSelfUpdateCheck> => {
      const entry = (await readPluginLockfile(this.pluginsDir)).plugins[pluginKey]
      if (!isGitEntry(entry) || !this.activeInstall(entry, owner) || !valid(entry.version)) {
        return { status: 'unsupported' }
      }
      if (PLUGIN_COMMIT_PATTERN.test(entry.source.ref)) {
        return { status: 'pinned', currentVersion: entry.version }
      }
      const candidate = await stageGitUpdateCandidate(this.options.service, entry)
      if (!candidate) {
        this.tickets.delete(pluginKey)
        return { status: 'up-to-date', currentVersion: entry.version }
      }
      try {
        if (!(await this.matchesInstalled(entry, owner))) {
          return { status: 'unsupported' }
        }
        const identity = {
          ref: candidate.source.ref,
          commit: candidate.resolvedCommit,
          contentHash: candidate.contentHash,
          consentFingerprint: candidate.consentFingerprint
        }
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
          currentVersion: entry.version,
          version: candidate.manifest.version,
          candidateId
        }
      } finally {
        await candidate.dispose()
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
      if (review && this.isLive(review.ticket)) {
        if (review.ticket.candidateId !== candidateId) {
          return busy
        }
        openReview(review.payload)
        return { status: 'review-required' }
      }
      this.reviews.delete(pluginKey)
      return this.apply(ticket, openReview)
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
          this.tickets.delete(pluginKey)
          return approve ? this.apply(review.ticket) : { status: 'cancelled' }
        })
      }
    }
    return changed
  }

  private async apply(
    ticket: Ticket,
    openReview?: (review: PluginGitUpdateReview) => void
  ): Promise<PluginSelfUpdateRequest> {
    const { previous, owner } = ticket
    const { pluginKey } = previous
    if (!this.isLive(ticket) || !(await this.matchesInstalled(previous, owner))) {
      this.tickets.delete(pluginKey)
      return changed
    }
    const candidate = await stageGitUpdateCandidate(
      this.options.service,
      previous,
      ticket.candidate
    )
    if (!candidate) {
      this.tickets.delete(pluginKey)
      return changed
    }
    try {
      const installed = this.activeInstall(previous, owner)
      if (!installed || !this.isLive(ticket)) {
        return changed
      }
      const growth = await readPreviewAccessGrowth(installed, candidate)
      if (!(await this.matchesInstalled(previous, owner))) {
        return changed
      }
      if (openReview && pluginUpdateGrowsAccess(growth)) {
        const payload: PluginGitUpdateReview = {
          reviewId: randomUUID(),
          installedHash: previous.contentHash,
          installedManifest: installed.manifest,
          preview: {
            pluginKey,
            manifest: candidate.manifest,
            source: { kind: 'git', url: previous.source.url, ref: candidate.source.ref },
            resolvedCommit: candidate.resolvedCommit,
            accessGrowth: growth,
            official: false,
            bundled: false
          }
        }
        openReview(payload)
        this.reviews.set(pluginKey, { ticket, payload })
        return { status: 'review-required' }
      }

      this.tickets.delete(pluginKey)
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
        approve: approveCandidate
      })
      if (!outcome.ok) {
        if (outcome.error === PLUGIN_INSTALL_CANDIDATE_CHANGED) {
          return changed
        }
        throw new Error(outcome.error)
      }
      if (!openReview && outcome.needsReview !== false) {
        await approveCandidate(pluginKey, candidate.consentFingerprint)
      }
      return { status: 'updated', version: outcome.version }
    } finally {
      await candidate.dispose()
    }
  }

  private activeInstall(previous: GitEntry, owner: number) {
    const plugin = this.options.service.findApprovedPlugin(previous.pluginKey, true)
    return plugin &&
      !plugin.isDev &&
      plugin.contentHash === previous.contentHash &&
      plugin.manifest.version === previous.version &&
      teamAllowsPluginInstallSource(previous.source) &&
      this.options.isCurrentWindow(owner)
      ? plugin
      : null
  }

  private async matchesInstalled(previous: GitEntry, owner: number): Promise<boolean> {
    const installed = (await readPluginLockfile(this.pluginsDir)).plugins[previous.pluginKey]
    return sameInstall(installed, previous) && this.activeInstall(previous, owner) !== null
  }

  private isLive(ticket: Ticket): boolean {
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

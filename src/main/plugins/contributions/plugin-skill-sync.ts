// Keeps the agents' skills in step with the skills enabled, approved plugins add, on this host only.
import { homedir } from 'node:os'
import type { PluginChangeEvent } from '../../../shared/plugins/events/plugin-change-event'
import type { PluginActivationState } from '../../../shared/plugins/approval/plugin-consent-state'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  isInvalidDiscoveredPlugin,
  type DiscoveredPlugin,
  type ValidDiscoveredPlugin
} from '../discovery/plugin-discovery'
import { onPluginRemoved } from '../installation/plugin-removal-events'
import type { PluginSkillPlacement, PluginSkillPlacementContext } from './plugin-skill-placement'

type PluginSource = {
  whenReady(): Promise<void>
  onChanged(listener: (event: PluginChangeEvent) => void): () => void
  getDiscovered(): readonly DiscoveredPlugin[]
  isApprovedPlugin(plugin: ValidDiscoveredPlugin): boolean
  activationState(plugin: ValidDiscoveredPlugin): PluginActivationState
  options: { getPluginConsents(): Record<string, string> }
}

type PluginSkillPlan = {
  skills: PluginSkillPlacement[]
  kept: Set<string>
  /** A plugin's folder could not be read this time; its skills were kept, and the sync retries. */
  readFailed: boolean
}

// Why these codes: they say the folder could not be read now, not that its content changed.
const TRANSIENT_READ_CODES = new Set([
  'EACCES',
  'EPERM',
  'EBUSY',
  'EMFILE',
  'ENFILE',
  'EAGAIN',
  'EIO',
  'ETIMEDOUT'
])

/** True when the error, or a `cause` it wraps, has one of those codes. Why never the message:
 *  it can hold a path, and a rejected `skills/EIO` link is a content failure, not a read one. */
export function isTransientReadError(error: unknown): boolean {
  let current: unknown = error
  for (let depth = 0; depth < 4 && typeof current === 'object' && current !== null; depth += 1) {
    const code: unknown = 'code' in current ? current.code : undefined
    if (typeof code === 'string' && TRANSIENT_READ_CODES.has(code)) {
      return true
    }
    current = 'cause' in current ? current.cause : undefined
  }
  return false
}

/**
 * Every skill an enabled, approved plugin adds, read from the bytes the user reviewed. A plugin
 * whose recorded approval names an earlier version is kept as placed, not removed, and so is one
 * whose folder could not be read this time. A disabled, blocked, uninstalled or changed one, or
 * one whose skills fail their checks, adds nothing.
 */
export async function pluginSkillPlan(
  service: PluginSource,
  log: (message: string) => void
): Promise<PluginSkillPlan> {
  const { resolvePluginSkills } = await import('../artifacts/plugin-skill-folder')
  const { verifyDeclarativePluginContent } =
    await import('../artifacts/plugin-declarative-content-integrity')
  const { reviewedSkillFiles } = await import('./plugin-skill-placement')
  const kept = new Set<string>()
  const skills: PluginSkillPlacement[] = []
  let readFailed = false
  const consents = service.options.getPluginConsents()
  for (const plugin of service.getDiscovered()) {
    if (isInvalidDiscoveredPlugin(plugin)) {
      continue
    }
    // Why before the empty check: an update awaiting approval that drops its skills keeps them.
    if (!service.isApprovedPlugin(plugin)) {
      if (service.activationState(plugin) === 'pending' && plugin.pluginKey in consents) {
        kept.add(plugin.pluginKey)
      }
      continue
    }
    if (plugin.manifest.contributes.skills.length === 0) {
      continue
    }
    try {
      const fileDigests = new Map<string, string>()
      await verifyDeclarativePluginContent(plugin, fileDigests)
      const contentIdentity = plugin.consentContentHash ?? plugin.contentHash ?? ''
      for (const skill of await resolvePluginSkills(
        plugin.rootDir,
        plugin.manifest.contributes.skills
      )) {
        skills.push({
          ...skill,
          pluginKey: plugin.pluginKey,
          contentIdentity,
          reviewedFiles: reviewedSkillFiles(fileDigests, skill.path)
        })
      }
    } catch (error) {
      // Why keep: removing on a passing read error would leave the skills gone once it clears.
      if (isTransientReadError(error)) {
        kept.add(plugin.pluginKey)
        readFailed = true
        log(`[plugins] kept the skills of ${plugin.pluginKey}, will retry: ${String(error)}`)
        continue
      }
      log(`[plugins] skipped the skills of ${plugin.pluginKey}: ${String(error)}`)
    }
  }
  // Why sorted: when two plugins add one name, the same plugin places it on every sync.
  skills.sort((a, b) => a.pluginKey.localeCompare(b.pluginKey))
  return { skills, kept, readFailed }
}

/** This user's home and agents, resolved as `orca skills install` resolves them. */
async function placementContext(
  hostIdentity: string,
  signal: AbortSignal,
  detectAgents: boolean
): Promise<PluginSkillPlacementContext> {
  const { localBundledSkillInput } =
    await import('../../skills/bundled-skill-install/bundled-skill-local-host')
  const homeDirectory = homedir()
  const orcaStateDirectory = getAppEnvironment().getPath('userData')
  const input = await localBundledSkillInput({
    userDataPath: orcaStateDirectory,
    destination: { scope: 'global', homeDirectory },
    // Why skip: finding agents starts a login shell, and removing a skill needs no agents.
    ...(detectAgents ? {} : { agents: [] }),
    selection: {}
  })
  return {
    homeDirectory,
    orcaStateDirectory,
    destinationIdentity: `global:${hostIdentity}`,
    hostIdentity,
    detectedProviders: input.agents,
    providerRootOverrides: input.providerRootOverrides,
    signal
  }
}

// Why retry: a pass that failed (a folder briefly locked or unreadable) may have no later event to
// rerun it, and global disable stops the safety-list refresh. Bounded, so a lasting failure stops.
const RETRY_DELAYS_MS = [30_000, 2 * 60_000, 10 * 60_000]

/**
 * Syncs after each plugin content change (startup's first refresh included) and uninstall. One
 * sync at a time: a request during one aborts it and runs once more after, so a plugin disabled
 * meanwhile is never placed back. A pass with errors (not conflicts) retries a few times.
 */
export function installPluginSkillSync(
  service: PluginSource,
  hostIdentity: () => string,
  log: (message: string) => void = console.warn
): () => void {
  let running: AbortController | null = null
  let again = false
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  let retries = 0
  let disposed = false
  const scheduleRetry = (): void => {
    if (disposed || retryTimer || retries >= RETRY_DELAYS_MS.length) {
      return
    }
    retryTimer = setTimeout(() => {
      retryTimer = null
      void sync(true)
    }, RETRY_DELAYS_MS[retries])
    retries += 1
    retryTimer.unref?.()
  }
  const sync = async (isRetry = false): Promise<void> => {
    if (!isRetry) {
      // Why reset: a new change starts a fresh run of retries.
      retries = 0
      if (retryTimer) {
        clearTimeout(retryTimer)
        retryTimer = null
      }
    }
    if (running) {
      again = true
      running.abort()
      return
    }
    let failed = false
    try {
      do {
        again = false
        failed = false
        const run = new AbortController()
        running = run
        // Why after settling: mid-refresh nothing reads as approved, which would remove every skill.
        await service.whenReady()
        let changedDisk = false
        try {
          const plan = await pluginSkillPlan(service, log)
          const { placePluginSkills } = await import('./plugin-skill-placement')
          // Why assume a change until it returns: a pass aborted or failed midway may already have
          // placed or removed a skill, and the rerun then finds nothing left to change.
          changedDisk = true
          const result = await placePluginSkills(
            plan.skills,
            await placementContext(hostIdentity(), run.signal, plan.skills.length > 0),
            plan.kept
          )
          for (const conflict of result.conflicts) {
            const owner = conflict.pluginKey ? ` from ${conflict.pluginKey}` : ''
            log(`[plugins] left skill "${conflict.name}"${owner} alone: ${conflict.reason}`)
          }
          for (const error of result.errors) {
            log(`[plugins] could not sync a skill: ${error}`)
          }
          failed = result.errors.length > 0 || plan.readFailed
          // Why keep it on errors: a skill that failed midway may already have changed disk.
          changedDisk = result.errors.length > 0 || result.placed.length + result.removed.length > 0
        } catch (error) {
          if (!run.signal.aborted) {
            log(`[plugins] could not sync plugin skills: ${String(error)}`)
            failed = true
          }
        } finally {
          if (changedDisk) {
            const { clearSkillDiscoveryCaches } =
              await import('../../skills/discovery/skill-discovery-target')
            clearSkillDiscoveryCaches()
          }
        }
      } while (again)
    } finally {
      running = null
    }
    if (failed) {
      scheduleRetry()
    } else {
      retries = 0
    }
  }
  const stopChanges = service.onChanged((event) => {
    if (event.contentPacksChanged) {
      void sync()
    }
  })
  const stopRemovals = onPluginRemoved(() => void sync())
  return () => {
    disposed = true
    if (retryTimer) {
      clearTimeout(retryTimer)
    }
    running?.abort()
    stopChanges()
    stopRemovals()
  }
}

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

type PluginSkillPlan = { skills: PluginSkillPlacement[]; kept: Set<string> }

/**
 * Every skill an enabled, approved plugin adds, read from the bytes the user reviewed. A plugin
 * whose recorded approval names an earlier version is kept as placed, not removed; a disabled,
 * blocked, uninstalled or unreadable one adds nothing.
 */
async function pluginSkillPlan(
  service: PluginSource,
  log: (message: string) => void
): Promise<PluginSkillPlan> {
  const { resolvePluginSkills } = await import('../artifacts/plugin-skill-folder')
  const { verifyDeclarativePluginContent } =
    await import('../artifacts/plugin-declarative-content-integrity')
  const kept = new Set<string>()
  const skills: PluginSkillPlacement[] = []
  const consents = service.options.getPluginConsents()
  for (const plugin of service.getDiscovered()) {
    if (isInvalidDiscoveredPlugin(plugin) || plugin.manifest.contributes.skills.length === 0) {
      continue
    }
    if (!service.isApprovedPlugin(plugin)) {
      if (service.activationState(plugin) === 'pending' && plugin.pluginKey in consents) {
        kept.add(plugin.pluginKey)
      }
      continue
    }
    try {
      await verifyDeclarativePluginContent(plugin)
      const contentIdentity = plugin.consentContentHash ?? plugin.contentHash ?? ''
      for (const skill of await resolvePluginSkills(
        plugin.rootDir,
        plugin.manifest.contributes.skills
      )) {
        skills.push({ ...skill, pluginKey: plugin.pluginKey, contentIdentity })
      }
    } catch (error) {
      log(`[plugins] skipped the skills of ${plugin.pluginKey}: ${String(error)}`)
    }
  }
  // Why sorted: when two plugins add one name, the same plugin places it on every sync.
  skills.sort((a, b) => a.pluginKey.localeCompare(b.pluginKey))
  return { skills, kept }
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

/**
 * Syncs after each plugin content change (startup's first refresh included) and uninstall. One
 * sync at a time: a request during one aborts it and runs once more after, so a plugin disabled
 * meanwhile is never placed back.
 */
export function installPluginSkillSync(
  service: PluginSource,
  hostIdentity: () => string,
  log: (message: string) => void = console.warn
): () => void {
  let running: AbortController | null = null
  let again = false
  const sync = async (): Promise<void> => {
    if (running) {
      again = true
      running.abort()
      return
    }
    try {
      do {
        again = false
        const run = new AbortController()
        running = run
        // Why after settling: mid-refresh nothing reads as approved, which would remove every skill.
        await service.whenReady()
        try {
          const plan = await pluginSkillPlan(service, log)
          const { placePluginSkills } = await import('./plugin-skill-placement')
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
          if (result.placed.length + result.removed.length > 0) {
            const { clearSkillDiscoveryCaches } =
              await import('../../skills/discovery/skill-discovery-target')
            clearSkillDiscoveryCaches()
          }
        } catch (error) {
          if (!run.signal.aborted) {
            log(`[plugins] could not sync plugin skills: ${String(error)}`)
          }
        }
      } while (again)
    } finally {
      running = null
    }
  }
  const stopChanges = service.onChanged((event) => {
    if (event.contentPacksChanged) {
      void sync()
    }
  })
  const stopRemovals = onPluginRemoved(() => void sync())
  return () => {
    running?.abort()
    stopChanges()
    stopRemovals()
  }
}

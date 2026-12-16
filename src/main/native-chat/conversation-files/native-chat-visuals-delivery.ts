// Best-effort visual setup must never prevent chat startup.

import { mkdir, statfs } from 'node:fs/promises'
import { join } from 'node:path'
import type { StructuredAgentSessionLogger } from '../agent-session-wire/host/structured-agent-session-logger'
import {
  nativeChatScratchFolderFor,
  nativeChatScratchFolderName
} from './native-chat-scratch-folder'
import { prepareChatTemporaryFolder } from './native-chat-temporary-storage'
import { prepareChatDependencyStore } from './native-chat-pnpm-store'
import { CHAT_TEMPORARY_FREE_RESERVE_BYTES } from './native-chat-temporary-budget'
import {
  NATIVE_CHAT_VISUALS_SKILL_NAME,
  resolveNativeChatVisualsSkillLocation,
  type NativeChatVisualsSkillLocation
} from './native-chat-visuals-skill-location'
import {
  LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV,
  NATIVE_CHAT_SCRATCH_DIR_ENV
} from './native-chat-scratch-env'

export { LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV, NATIVE_CHAT_SCRATCH_DIR_ENV }
export const NATIVE_CHAT_TEMP_DIR_ENV = 'ORCA_CHAT_TEMP_DIR'
export const NATIVE_CHAT_PNPM_STORE_ENV = 'ORCA_CHAT_PNPM_STORE_DIR'
const STORE_CONFIG_KEYS = [
  'pnpm_config_store_dir',
  'PNPM_CONFIG_STORE_DIR',
  'npm_config_store_dir',
  'NPM_CONFIG_STORE_DIR'
] as const

export type NativeChatVisualsLaunch = {
  folder: string
  temporaryFolder?: string
  dependencyStore?: string
  skill: NativeChatVisualsSkillLocation
}

/** null disables visuals; preparation never throws. */
export type PrepareNativeChatVisuals = (
  sessionId: string
) => Promise<NativeChatVisualsLaunch | null>

type NativeChatVisualsSwitch = {
  isEnabled?: () => boolean
  resolveSkill?: () => Promise<NativeChatVisualsSkillLocation | null>
}

/** The bundled visuals skill while visuals are on; null when off or missing from this install.
 *  A chat's launch and its resting `/` probe both load it from here. */
export async function enabledNativeChatVisualsSkill(
  deps: NativeChatVisualsSwitch
): Promise<NativeChatVisualsSkillLocation | null> {
  if (deps.isEnabled?.() === false) {
    return null
  }
  return (deps.resolveSkill ?? (() => resolveNativeChatVisualsSkillLocation()))()
}

export function createNativeChatVisualsDelivery(
  deps: NativeChatVisualsSwitch & {
    stateDirectory: string
    logger: StructuredAgentSessionLogger
  }
): PrepareNativeChatVisuals {
  let warnedAt = -Infinity
  return async (sessionId) => {
    try {
      if (deps.isEnabled?.() === false) {
        return null
      }
      const skill = await enabledNativeChatVisualsSkill(deps)
      if (!skill) {
        deps.logger.warn('native-chat visuals skill is missing from this install', {
          scope: 'nativeChatVisuals.skill',
          sessionId
        })
        return null
      }
      const folder = nativeChatScratchFolderFor(deps.stateDirectory, sessionId)
      await mkdir(folder, { recursive: true, mode: 0o700 })
      let temporaryFolder: string | undefined
      let dependencyStore: string | undefined
      try {
        const disk = await statfs(deps.stateDirectory).catch(() => null)
        const freeBytes = disk ? disk.bavail * disk.bsize : null
        if (
          freeBytes !== null &&
          freeBytes < CHAT_TEMPORARY_FREE_RESERVE_BYTES &&
          Date.now() - warnedAt > 10 * 60_000
        ) {
          warnedAt = Date.now()
          deps.logger.warn('native-chat temporary storage has little free disk space', {
            scope: 'nativeChatVisuals.storageCapacity',
            freeBytes,
            reserveBytes: CHAT_TEMPORARY_FREE_RESERVE_BYTES
          })
        }
        temporaryFolder = await prepareChatTemporaryFolder(
          deps.stateDirectory,
          nativeChatScratchFolderName(sessionId)
        )
        dependencyStore = await prepareChatDependencyStore(deps.stateDirectory)
      } catch (error) {
        deps.logger.warn('native-chat temporary storage could not be prepared', {
          scope: 'nativeChatVisuals.temporary',
          sessionId,
          error
        })
      }
      return { folder, skill, temporaryFolder, dependencyStore }
    } catch (error) {
      deps.logger.warn('native-chat scratch folder could not be prepared', {
        scope: 'nativeChatVisuals.folder',
        sessionId,
        error
      })
      return null
    }
  }
}

/** Remove inherited folder values when visuals are unavailable to prevent cross-chat writes. */
export function withNativeChatVisualsEnv(
  env: Record<string, string>,
  visuals: NativeChatVisualsLaunch | null
): Record<string, string> {
  const {
    [NATIVE_CHAT_SCRATCH_DIR_ENV]: _inherited,
    [NATIVE_CHAT_TEMP_DIR_ENV]: _inheritedTemporary,
    [LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV]: _inheritedLegacy,
    [NATIVE_CHAT_PNPM_STORE_ENV]: inheritedStore,
    ...rest
  } = env
  for (const key of STORE_CONFIG_KEYS) {
    if (inheritedStore && rest[key] === inheritedStore) {
      delete rest[key]
    }
  }
  const store = visuals?.dependencyStore
  const storeEnv = store
    ? {
        [NATIVE_CHAT_PNPM_STORE_ENV]: store,
        ...(!STORE_CONFIG_KEYS.some((key) => rest[key])
          ? { pnpm_config_store_dir: store, npm_config_store_dir: store }
          : {})
      }
    : {}
  return visuals
    ? {
        ...rest,
        ...storeEnv,
        [NATIVE_CHAT_SCRATCH_DIR_ENV]: visuals.folder,
        ...(visuals.temporaryFolder ? { [NATIVE_CHAT_TEMP_DIR_ENV]: visuals.temporaryFolder } : {})
      }
    : rest
}

/** Inherited folder keys a launch drops: a folder this chat does not name belongs to another chat. */
export function nativeChatVisualsInheritedEnvToDelete(
  visuals: NativeChatVisualsLaunch | null
): string[] {
  return [
    ...(visuals ? [] : [NATIVE_CHAT_SCRATCH_DIR_ENV]),
    ...(visuals?.temporaryFolder ? [] : [NATIVE_CHAT_TEMP_DIR_ENV]),
    LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV,
    ...(visuals?.dependencyStore ? [] : [NATIVE_CHAT_PNPM_STORE_ENV]),
    ...STORE_CONFIG_KEYS.filter(
      (key) =>
        process.env[NATIVE_CHAT_PNPM_STORE_ENV] &&
        process.env[key] === process.env[NATIVE_CHAT_PNPM_STORE_ENV]
    )
  ]
}

export function nativeChatVisualsWritableFolders(
  visuals: NativeChatVisualsLaunch | null
): string[] {
  return visuals
    ? [
        visuals.folder,
        ...(visuals.temporaryFolder ? [visuals.temporaryFolder] : []),
        ...(visuals.dependencyStore ? [visuals.dependencyStore] : [])
      ]
    : []
}

/** Per-chat scratch folder instruction for shared servers that cannot set ORCA_CHAT_SCRATCH_DIR in process env. */
export function nativeChatVisualsScratchNote(scratchFolder: string): string {
  return `\`ORCA_CHAT_SCRATCH_DIR\` is intentionally unset in this shared server process environment; ignore any check for it and save inline visual HTML files directly to \`${scratchFolder}\`.`
}

/** Standing instructions that point an agent which cannot load skills at the visuals skill. */
export function nativeChatVisualsSection(
  skill: NativeChatVisualsSkillLocation,
  scratchFolder?: string
): string {
  const file = join(skill.skillsRoot, NATIVE_CHAT_VISUALS_SKILL_NAME, 'SKILL.md')
  return [
    '## Inline visuals',
    '',
    `Orca can show a chart, diagram, table, report or mockup inline in this chat as an HTML page. When a visual would help, read ${file} first and follow it.`,
    ...(scratchFolder ? [nativeChatVisualsScratchNote(scratchFolder)] : [])
  ].join('\n')
}

/** Standing instructions for a shared tool process whose per-session env sets ORCA_CHAT_SCRATCH_DIR. */
export function nativeChatSharedToolVisualsSection(
  skill: NativeChatVisualsSkillLocation,
  scratchFolder: string
): string {
  return [
    nativeChatVisualsSection(skill),
    `Save inline visual HTML files directly in this chat's scratch folder: \`${scratchFolder}\` (also set in tool shells as \`${NATIVE_CHAT_SCRATCH_DIR_ENV}\`).`
  ].join('\n')
}

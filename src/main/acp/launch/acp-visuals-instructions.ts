// Agents that cannot load Orca's visuals skill learn of it from their standing instructions.

import type { ReadOnlySessionMode } from '../../bots/bot-look-around-policy'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import {
  LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV,
  NATIVE_CHAT_SCRATCH_DIR_ENV,
  nativeChatSharedToolVisualsSection,
  nativeChatVisualsSection,
  withNativeChatVisualsEnv,
  type NativeChatVisualsLaunch
} from '../../native-chat/conversation-files/native-chat-visuals-delivery'
import { nativeChatA2uiSection } from '../../native-chat/conversation-files/native-chat-a2ui-skill-location'
import type { NativeChatSkillRoot } from '../../native-chat/native-chat-skill-roots'
import type { AcpLaunchSpec } from './acp-launch-contract'
import { acpLaunchInstructions, type AcpInstructionsLaunch } from './acp-instructions'

/** Whether a launch may prepare inline visuals; guards read-only/tool-free in depth beside composition. */
export function canLoadAcpVisuals(
  spec: AcpLaunchSpec,
  basis: { readOnly: ReadOnlySessionMode | null; toolFree: boolean }
): boolean {
  return (
    !basis.readOnly &&
    !basis.toolFree &&
    (Boolean(spec.skillRoots) ||
      visualsByInstructions(spec) ||
      spec.sharedToolProcess?.deliverVisuals === true)
  )
}

export type AcpVisualsLaunchFields = AcpInstructionsLaunchFields & {
  /** Per-chat directories granted to the session (such as the inline visuals scratch folder). */
  additionalDirectories?: readonly string[]
  /** This chat's own inline visuals scratch folder, when visuals were prepared for the launch. */
  visualsScratchFolder?: string
  /** Per-chat inline visuals instructions published through a shared tool process plugin. */
  sharedToolVisualsPrompt?: string
}

/** Bundles instruction/visual launch fields, per-chat CLI `--add-dir` paths, and visuals env hooks. */
export function acpVisualsLaunch(
  spec: Pick<AcpLaunchSpec, 'sharedServer' | 'sharedToolProcess'>,
  instructions: AcpInstructionsLaunch | null,
  visuals: NativeChatVisualsLaunch | null
): {
  cliDirs?: readonly string[]
  fields: AcpVisualsLaunchFields
  applyEnv: (env: Record<string, string>) => Record<string, string>
  envToDelete: readonly string[]
} {
  const dirs = visuals ? [visuals.folder] : undefined
  const sharedToolVisualsPrompt =
    spec.sharedToolProcess?.deliverVisuals && visuals
      ? nativeChatSharedToolVisualsSection(visuals.skill, visuals.folder)
      : undefined
  return {
    // Shared servers and shared tool processes serve multiple chats, so per-chat dirs never go on CLI argv.
    ...(!spec.sharedServer && !spec.sharedToolProcess && dirs ? { cliDirs: dirs } : {}),
    fields: {
      ...acpInstructionsLaunchFields(instructions),
      ...(dirs ? { additionalDirectories: dirs } : {}),
      ...(visuals ? { visualsScratchFolder: visuals.folder } : {}),
      ...(sharedToolVisualsPrompt ? { sharedToolVisualsPrompt } : {})
    },
    applyEnv: (env) => withNativeChatVisualsEnv(env, visuals),
    // An inherited scratch directory belongs to a different chat.
    envToDelete: [
      ...(visuals ? [] : [NATIVE_CHAT_SCRATCH_DIR_ENV]),
      LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV
    ]
  }
}

/** Whether the visuals skill may reach this agent through its standing instructions. */
export function visualsByInstructions(spec: AcpLaunchSpec): boolean {
  return spec.instructions !== undefined && !spec.instructionsInWorkspace
}

function optionalAroundSessionOpen(
  agent: AcpLaunchSpec['agent'],
  sessionId: string,
  place: NonNullable<AcpInstructionsLaunch['aroundSessionOpen']>,
  logger?: StructuredAgentSessionLogger
): NonNullable<AcpInstructionsLaunch['aroundSessionOpen']> {
  return async (cwd) => {
    try {
      return await place(cwd)
    } catch (error) {
      logger?.warn(`${agent} cannot place the visuals instructions; the chat has no visuals`, {
        scope: 'nativeChatVisuals.acp',
        sessionId,
        cwd,
        error
      })
      return async () => undefined
    }
  }
}

export type AcpInstructionsLaunchFields = Pick<
  AcpInstructionsLaunch,
  | 'sessionMeta'
  | 'resumeSessionMeta'
  | 'takesSessionMeta'
  | 'sessionMetaOptional'
  | 'aroundSessionOpen'
  | 'reopenNotice'
  | 'release'
>

/** Picks the optional launch fields carried from delivered instructions onto AcpStructuredLaunch. */
export function acpInstructionsLaunchFields(
  instructions: AcpInstructionsLaunch | null
): AcpInstructionsLaunchFields {
  if (!instructions) {
    return {}
  }
  return {
    ...(instructions.sessionMeta
      ? {
          sessionMeta: instructions.sessionMeta,
          takesSessionMeta: instructions.takesSessionMeta,
          ...(instructions.resumeSessionMeta
            ? { resumeSessionMeta: instructions.resumeSessionMeta }
            : {}),
          ...(instructions.sessionMetaOptional ? { sessionMetaOptional: true as const } : {})
        }
      : {}),
    ...(instructions.aroundSessionOpen
      ? { aroundSessionOpen: instructions.aroundSessionOpen }
      : {}),
    ...(instructions.reopenNotice ? { reopenNotice: instructions.reopenNotice } : {}),
    ...(instructions.release ? { release: instructions.release } : {})
  }
}

/** Adds the visuals (and a2ui) section for an unloaded skill; neither stops a chat that would start without them. */
export async function acpInstructionsWithVisuals(
  spec: AcpLaunchSpec,
  deps: { dataDirectory: string; logger?: StructuredAgentSessionLogger },
  input: Parameters<typeof acpLaunchInstructions>[2],
  unloadedVisuals: NativeChatVisualsLaunch | null,
  unloadedA2ui: NativeChatSkillRoot | null = null
): Promise<{ launch: AcpInstructionsLaunch | null; visuals: boolean }> {
  if (visualsByInstructions(spec) && (unloadedVisuals || unloadedA2ui)) {
    const section = [
      ...(unloadedVisuals
        ? [
            nativeChatVisualsSection(
              unloadedVisuals.skill,
              spec.sharedServer ? unloadedVisuals.folder : undefined
            )
          ]
        : []),
      ...(unloadedA2ui ? [nativeChatA2uiSection(unloadedA2ui)] : [])
    ].join('\n\n')
    const resumeSessionMeta =
      unloadedVisuals && spec.sharedServer
        ? spec.instructions?.resumeVisualsMeta?.(unloadedVisuals.folder)
        : undefined
    try {
      const launch = await acpLaunchInstructions(spec, deps.dataDirectory, {
        ...input,
        text: input.text ? `${input.text}\n\n${section}` : section
      })
      const aroundSessionOpen =
        !input.text && launch?.aroundSessionOpen
          ? optionalAroundSessionOpen(
              spec.agent,
              input.sessionId,
              launch.aroundSessionOpen,
              deps.logger
            )
          : undefined
      const withMeta = launch
        ? {
            ...launch,
            ...(!input.text ? { sessionMetaOptional: true as const } : {}),
            ...(aroundSessionOpen ? { aroundSessionOpen } : {}),
            ...(resumeSessionMeta ? { resumeSessionMeta } : {})
          }
        : null
      return { launch: withMeta, visuals: unloadedVisuals !== null }
    } catch (error) {
      deps.logger?.warn(
        `${spec.agent} cannot take the chat instructions; visuals or a2ui load failed`,
        {
          scope: 'nativeChatVisuals.acp',
          sessionId: input.sessionId,
          error
        }
      )
    }
  }
  return { launch: await acpLaunchInstructions(spec, deps.dataDirectory, input), visuals: false }
}

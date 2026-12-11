// Agents that cannot load Orca's visuals skill learn of it from their standing instructions.

import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import {
  nativeChatVisualsSection,
  type NativeChatVisualsLaunch
} from '../../native-chat/conversation-files/native-chat-visuals-delivery'
import type { AcpLaunchSpec } from './acp-launch-contract'
import { acpLaunchInstructions, type AcpInstructionsLaunch } from './acp-instructions'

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
  | 'systemPrompt'
  | 'sessionMeta'
  | 'resumeSessionMeta'
  | 'takesSessionMeta'
  | 'sessionInstructionsOptional'
  | 'aroundSessionOpen'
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
    ...(instructions.systemPrompt ? { systemPrompt: instructions.systemPrompt } : {}),
    ...(instructions.sessionInstructionsOptional
      ? { sessionInstructionsOptional: true as const }
      : {}),
    ...(instructions.sessionMeta
      ? {
          sessionMeta: instructions.sessionMeta,
          takesSessionMeta: instructions.takesSessionMeta,
          ...(instructions.resumeSessionMeta
            ? { resumeSessionMeta: instructions.resumeSessionMeta }
            : {})
        }
      : {}),
    ...(instructions.aroundSessionOpen
      ? { aroundSessionOpen: instructions.aroundSessionOpen }
      : {}),
    ...(instructions.release ? { release: instructions.release } : {})
  }
}

/** Adds the visuals section for an unloaded skill; visuals never stop a chat that would start without them. */
export async function acpInstructionsWithVisuals(
  spec: AcpLaunchSpec,
  deps: { dataDirectory: string; logger?: StructuredAgentSessionLogger },
  input: Parameters<typeof acpLaunchInstructions>[2],
  unloadedVisuals: NativeChatVisualsLaunch | null
): Promise<{ launch: AcpInstructionsLaunch | null; visuals: boolean }> {
  if (unloadedVisuals && visualsByInstructions(spec)) {
    const section = nativeChatVisualsSection(
      unloadedVisuals.skill,
      spec.sharedServer ? unloadedVisuals.folder : undefined
    )
    const resumeSessionMeta = spec.sharedServer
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
            ...(!input.text ? { sessionInstructionsOptional: true as const } : {}),
            ...(aroundSessionOpen ? { aroundSessionOpen } : {}),
            ...(resumeSessionMeta ? { resumeSessionMeta } : {})
          }
        : null
      return { launch: withMeta, visuals: true }
    } catch (error) {
      deps.logger?.warn(
        `${spec.agent} cannot take the visuals instructions; the chat has no visuals`,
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

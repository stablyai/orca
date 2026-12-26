import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type {
  NativeChatVisualsLaunch,
  PrepareNativeChatVisuals
} from '../../native-chat/conversation-files/native-chat-visuals-delivery'
import { resolveProviderChildEnv } from '../../provider-process/provider-process-launch'
import type { ReadOnlySessionMode } from '../../bots/bot-look-around-policy'
import { visualsByInstructions } from './acp-visuals-instructions'
import type { AcpLaunchSpec } from './acp-launch-contract'
import type { AcpSkillRootsLaunch } from './acp-skill-roots'
import type { NativeChatSkillRoot } from '../../native-chat/native-chat-skill-roots'

export type AcpLaunchVisualsDeps = {
  prepareVisuals?: PrepareNativeChatVisuals
  logger?: StructuredAgentSessionLogger
}

/** What the child will see: inherited values under the launch's, less the removed keys. */
export function childEnvironmentView(
  env: Readonly<Record<string, string>>,
  inherited: NodeJS.ProcessEnv,
  envToDelete: readonly string[]
): Record<string, string> {
  const resolved = resolveProviderChildEnv({ env, envToDelete }, inherited)
  const view: Record<string, string> = {}
  for (const [key, value] of Object.entries(resolved)) {
    if (value !== undefined) {
      view[key] = value
    }
  }
  return view
}

/** Whether this acp launch takes the a2ui skill: the agent loads skill roots itself, or the
 *  instructions seam carries the section; `canLoadAcpVisuals` minus its shared-tool half. */
export async function acpA2uiRoot(
  basis: {
    readOnly: ReadOnlySessionMode | null
    toolFree: boolean
    a2ui: () => Promise<NativeChatSkillRoot | null>
  },
  spec: AcpLaunchSpec
): Promise<NativeChatSkillRoot | null> {
  if (basis.readOnly || basis.toolFree) {
    return null
  }
  return Boolean(spec.skillRoots) || visualsByInstructions(spec) ? basis.a2ui() : null
}

/** The skill roots this launch's agent loads: visuals, then a2ui, then the linked folder. */
export function acpLaunchSkillRoots(
  visuals: NativeChatVisualsLaunch | null,
  a2ui: NativeChatSkillRoot | null,
  linkedRoot: NativeChatSkillRoot | null
): NativeChatSkillRoot[] {
  return [
    ...(visuals ? [visuals.skill] : []),
    ...(a2ui ? [a2ui] : []),
    ...(linkedRoot ? [linkedRoot] : [])
  ]
}

/** Loading failures leave the chat without visuals and its linked skills in its instructions. */
export async function loadAcpSkillRoots(
  spec: AcpLaunchSpec,
  deps: AcpLaunchVisualsDeps,
  input: {
    sessionId: string
    roots: readonly NativeChatSkillRoot[]
    /** Orca's visuals skill, when it is one of the roots. */
    visualsRoot: NativeChatSkillRoot | null
    version: string | null
    env: Readonly<Record<string, string>>
    envToDelete: readonly string[]
    inherited: NodeJS.ProcessEnv
  }
): Promise<AcpSkillRootsLaunch | null> {
  const { skillRoots } = spec
  if (!skillRoots || input.roots.length === 0) {
    return null
  }
  try {
    const launch = await skillRoots({
      roots: input.roots,
      version: input.version,
      env: childEnvironmentView(input.env, input.inherited, input.envToDelete)
    })
    if (input.visualsRoot && !launch?.loaded.includes(input.visualsRoot)) {
      deps.logger?.warn(`${spec.agent} cannot load the visuals skill; the chat has no visuals`, {
        scope: 'nativeChatVisuals.acp',
        sessionId: input.sessionId,
        version: input.version
      })
    }
    return launch
  } catch (error) {
    deps.logger?.warn(`${spec.agent} skill folders could not be prepared`, {
      scope: 'nativeChatVisuals.acp',
      sessionId: input.sessionId,
      error
    })
    return null
  }
}

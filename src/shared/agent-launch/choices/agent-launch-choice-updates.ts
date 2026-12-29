import type { AgentStartupShell } from '../startup/tui-agent-startup-shell'
import { reconcileAgentChoiceArgs } from './agent-choice-reconciliation'
import {
  AGENT_LAUNCH_CHOICE_KEYS,
  normalizeAgentModelOptionChoices,
  type AgentChoicePatch
} from './agent-launch-choices'
import { projectAgentLaunchProfile } from './agent-launch-profile'
import type { AgentLaunchSettingsSource } from './agent-launch-settings'
import { normalizeTuiAgentArgsRecord, resolveTuiAgentLaunchArgs } from './tui-agent-launch-defaults'
import {
  applyAgentPermissionOverrides,
  agentPermissionArgs,
  resolveAgentPermission
} from '../permissions/tui-agent-permission-choice'
import { liftAgentPermissionArgs } from '../permissions/tui-agent-permission-lift'
import type { TuiAgent } from '../catalog/tui-agent'

/** Representation adapters share one reconciler and commit the complete agent tuple. */
export function agentLaunchChoiceUpdates(
  settings: AgentLaunchSettingsSource,
  agent: TuiAgent,
  input: { patch?: AgentChoicePatch; userArgs?: string },
  legacy?: { target: 'terminal' | 'legacy-permission'; shell: AgentStartupShell }
): AgentLaunchSettingsSource {
  const publication =
    legacy &&
    projectAgentLaunchProfile(agent, settings, {
      target: legacy.target,
      shell: legacy.shell
    })
  if (publication && input.userArgs?.trim() === publication.args.trim()) {
    return {}
  }
  const permissionMode = resolveAgentPermission(agent, settings).choice
  const storedArgs = settings.agentDefaultArgs?.[agent]
  const userArgs = input.userArgs ?? storedArgs ?? ''
  // A flag typed along with this pick is the user's own; only a stored one is a leftover.
  const replacesStoredFlag =
    input.patch?.permissionMode && liftAgentPermissionArgs(agent, storedArgs).choice
  // An unrelated pick must not turn a stored terminal flag into the permission chats use too.
  const keepsPermission =
    input.patch &&
    input.patch.permissionMode === undefined &&
    userArgs.trim() === (storedArgs ?? '').trim()
  const result = reconcileAgentChoiceArgs({
    agent,
    userArgs: replacesStoredFlag ? liftAgentPermissionArgs(agent, userArgs).args : userArgs,
    choices: {
      ...settings.agentLaunchChoices?.[agent],
      ...(legacy?.target === 'terminal' ? {} : { permissionMode })
    },
    keys: legacy
      ? new Set([
          ...AGENT_LAUNCH_CHOICE_KEYS,
          ...Object.keys(settings.agentLaunchChoices?.[agent]?.options ?? {})
        ])
      : keepsPermission
        ? new Set([...AGENT_LAUNCH_CHOICE_KEYS].filter((key) => key !== 'permissionMode'))
        : AGENT_LAUNCH_CHOICE_KEYS,
    mode: input.patch ? 'choice-edit' : 'arguments-edit',
    patch: input.patch,
    ...(legacy && publication && settings.agentLaunchChoices?.[agent]
      ? {
          publication: {
            shell: legacy.shell,
            generatedArgs: publication.args,
            launch: publication.launch,
            ...(publication.permissionArgs
              ? { permissionMode: publication.choices.permissionMode }
              : {})
          }
        }
      : {})
  })
  const removedPermission =
    legacy?.target === 'terminal' &&
    agentPermissionArgs(agent, permissionMode) &&
    resolveTuiAgentLaunchArgs(agent, settings, undefined, legacy?.shell).trim() !==
      (settings.agentDefaultArgs?.[agent]?.trim() ?? '')
  const nextPermission =
    result.choices.permissionMode ?? (removedPermission ? 'own' : permissionMode)
  const choices = { ...settings.agentLaunchChoices }
  const model = normalizeAgentModelOptionChoices(result.choices)
  if (model) {
    choices[agent] = model
  } else {
    delete choices[agent]
  }
  return {
    agentLaunchChoices: choices,
    agentDefaultArgs: normalizeTuiAgentArgsRecord({
      ...settings.agentDefaultArgs,
      [agent]: result.userArgs
    }),
    ...(input.patch?.permissionMode === 'default'
      ? applyAgentPermissionOverrides(settings, [agent], 'default')
      : nextPermission !== permissionMode
        ? applyAgentPermissionOverrides(settings, [agent], nextPermission)
        : {})
  }
}

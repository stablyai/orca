import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parse } from 'jsonc-parser'
import { writeOverlayOpenCodePluginAtomically } from '../../../../shared/agent-launch/plugins/opencode/opencode-plugin-atomic-write'
import { getStatusPluginEndpointSource } from '../../../opencode/status-hooks/plugin-source/status-plugin-endpoint-source'
import { getStatusPluginRuntimeStateSource } from '../../../opencode/status-hooks/plugin-source/status-plugin-runtime-state-source'
import { getStatusPluginMessagePreviewSource } from '../../../opencode/status-hooks/plugin-source/status-plugin-message-preview-source'
import { getStatusPluginSessionLineageSource } from '../../../opencode/status-hooks/plugin-source/status-plugin-session-lineage-source'
import { getStatusPluginPostSource } from '../../../opencode/status-hooks/plugin-source/status-plugin-post-source'
import { getStatusPluginDeliverySource } from '../../../opencode/status-hooks/plugin-source/status-plugin-delivery-source'
import { getStatusPluginOwnershipSource } from '../../../opencode/status-hooks/plugin-source/status-plugin-ownership-source'
import { getStatusPluginLifecycleSource } from '../../../opencode/status-hooks/plugin-source/status-plugin-lifecycle-source'
import type { BuildPtyHostEnvOptions } from './types'

const prepared = new Set<string>()

export function stageKiloStatusPluginEnv(
  env: Record<string, string>,
  opts: Pick<
    BuildPtyHostEnvOptions,
    'userDataPath' | 'launchAgent' | 'agentStatusHooksEnabled' | 'isWsl'
  >
): void {
  delete env.ORCA_KILO_STATUS_CONFIG
  if (
    opts.launchAgent !== 'kilo' ||
    !opts.agentStatusHooksEnabled ||
    opts.isWsl ||
    !env.ORCA_AGENT_LAUNCH_TOKEN ||
    !env.ORCA_PANE_KEY
  ) {
    return
  }
  const source = env.KILO_CONFIG_CONTENT ?? process.env.KILO_CONFIG_CONTENT
  const errors: Parameters<typeof parse>[1] = []
  const config: unknown = source?.trim() ? parse(source, errors, { allowTrailingComma: true }) : {}
  if (errors.length || !config || typeof config !== 'object' || Array.isArray(config)) {
    return
  }
  const { plugin, ...rest } = config as Record<string, unknown>
  if (plugin !== undefined && !Array.isArray(plugin)) {
    return
  }
  const filename = join(opts.userDataPath, 'agent-hooks', 'kilo', 'status.mjs')
  try {
    if (!prepared.has(filename)) {
      writeOverlayOpenCodePluginAtomically(filename, getKiloStatusPluginSource())
      prepared.add(filename)
    }
  } catch {
    return
  }
  env.ORCA_KILO_STATUS_CONFIG = JSON.stringify({
    ...rest,
    plugin: [...(plugin ?? []), pathToFileURL(filename).href]
  })
}

export function getKiloStatusPluginSource(): string {
  return [
    ...getStatusPluginEndpointSource(),
    ...getStatusPluginRuntimeStateSource(),
    ...getStatusPluginMessagePreviewSource(),
    ...getStatusPluginSessionLineageSource(),
    ...getStatusPluginPostSource('/hook/kilo'),
    ...getStatusPluginDeliverySource(false),
    ...getStatusPluginOwnershipSource(),
    ...getStatusPluginLifecycleSource(false),
    String.raw`
const lifecycleEvents = new Set([
  'session.status', 'session.idle',
  'permission.asked', 'permission.replied',
  'question.asked', 'question.replied', 'question.rejected'
]);

export default {
  id: 'orca-kilo-status',
  server(ctx) {
    if (!process.env.ORCA_KILO_STATUS || !ctx?.client?.session) return {};
    const factoryID = ++nextFactoryID;
    activeFactoryIDs.add(factoryID);
    return {
      config() {
        return enqueueLifecycle(() => post('SessionStart', {}));
      },
      event({ event }) {
        if (event?.type === 'session.created') {
          const info = event.properties?.info;
          if (info?.id && !info.parentID) rememberSessionRoot(info.id, info.id);
        }
        if (!lifecycleEvents.has(event?.type)) return;
        return enqueueLifecycle(() => handleLifecycleEvent(ctx.client, event, factoryID));
      }
    };
  }
};
`
  ].join('\n')
}

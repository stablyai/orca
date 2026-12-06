import {
  isTerminalLeafId,
  makePaneKey,
  parseLegacyNumericPaneKey
} from '../../../../shared/workspace-layout/stable-pane-id'
import { isOpaqueRemintedPaneKey } from '../../../../shared/workspace-layout/pane-key-alias'
import { isValidTerminalTabId } from '../../../../shared/workspace-layout/terminal-surfaces/terminal-tab-id'
import { LocalPtyProvider } from '../../../providers/local-pty/local-pty-provider'
import { resolvePathEnvKey } from '../../../pty/environment/windows-path-segment-merge'
import { routesFreshSpawnsToLocalProvider } from '../host-env/fresh-spawn-routing'
import { parseValidPaneKey } from '../pane/key-state'
import { shouldRefreshNativeClaudeAgentTeamsEnv } from '../pane/launch-authority'
import { selectWindowJcodeRuntimeDir, stampPtySpawnPaneEnv } from '../host-env/spawn-pane-env'
import type { PtyIpcSpawnState } from './spawn-state'
import { assemblePtyIpcSpawnCodexEnv } from './spawn-env-codex'
import {
  prepareAntigravityAccountForLaunch,
  resolveAntigravityPtyProxyForLaunch
} from '../../../antigravity/native-account-launch'
import { applyAntigravityAccountProxyEnv } from '../../../antigravity/antigravity-account-proxy-env'

export async function assemblePtyIpcSpawnEnv(ctx: PtyIpcSpawnState): Promise<void> {
  const args = ctx.args
  // Daemon providers bypass LocalPtyProvider environment assembly; inject the same host-local state here.
  const baseEnvWithAuth = ctx.claudeAuth ? { ...args.env, ...ctx.claudeAuth.envPatch } : args.env
  const spawnPaneKey = baseEnvWithAuth?.ORCA_PANE_KEY
  const parsedSpawnPaneKey = parseValidPaneKey(spawnPaneKey)
  const verifiedPaneKey =
    parsedSpawnPaneKey &&
    typeof args.tabId === 'string' &&
    args.tabId === parsedSpawnPaneKey.tabId &&
    args.leafId === parsedSpawnPaneKey.leafId
      ? makePaneKey(parsedSpawnPaneKey.tabId, parsedSpawnPaneKey.leafId)
      : null
  ctx.verifiedLeafId = verifiedPaneKey && parsedSpawnPaneKey ? parsedSpawnPaneKey.leafId : null
  ctx.metadataLeafId =
    typeof args.leafId === 'string' && isTerminalLeafId(args.leafId) ? args.leafId : null
  ctx.metadataPaneKey =
    typeof args.tabId === 'string' &&
    isValidTerminalTabId(args.tabId) &&
    args.tabId.length <= 512 &&
    ctx.metadataLeafId
      ? makePaneKey(args.tabId, ctx.metadataLeafId)
      : null
  ctx.legacySpawnPaneKey = verifiedPaneKey ? null : parseLegacyNumericPaneKey(spawnPaneKey)
  const normalizedSpawnPaneKey = spawnPaneKey?.trim() ?? ''
  ctx.opaqueRemintedSpawnPaneKey =
    verifiedPaneKey || !isOpaqueRemintedPaneKey(normalizedSpawnPaneKey)
      ? null
      : normalizedSpawnPaneKey
  ctx.migrationUnsupportedPaneKey =
    ctx.legacySpawnPaneKey &&
    typeof args.tabId === 'string' &&
    args.tabId === ctx.legacySpawnPaneKey.tabId &&
    typeof args.leafId === 'string' &&
    isTerminalLeafId(args.leafId)
      ? makePaneKey(args.tabId, args.leafId)
      : null
  ctx.stablePaneKey = verifiedPaneKey ?? ctx.migrationUnsupportedPaneKey ?? ctx.metadataPaneKey
  ctx.baseEnv = baseEnvWithAuth ? { ...baseEnvWithAuth } : undefined
  const shouldRefreshAgentTeamsEnv =
    !ctx.preAdoptedStablePane &&
    ctx.deps.runtime !== undefined &&
    ctx.stablePaneKey !== null &&
    shouldRefreshNativeClaudeAgentTeamsEnv({
      command: args.command,
      launchConfig: args.launchConfig
    })
  ctx.effectiveLaunchConfig = args.launchConfig
  const shouldPreAllocateTerminalHandle =
    ctx.deps.runtime !== undefined &&
    ((!(ctx.provider instanceof LocalPtyProvider) &&
      !routesFreshSpawnsToLocalProvider(ctx.provider)) ||
      shouldRefreshAgentTeamsEnv)
  const runtime = ctx.deps.runtime
  // A resume into an Agent-slept pane takes the handle the pane already answers to.
  const sleptPaneHandle =
    ctx.preAdoptedStablePane || !runtime ? null : runtime.sleptPaneHandleForSpawn(ctx.stablePaneKey)
  ctx.preAllocatedHandle =
    shouldPreAllocateTerminalHandle || sleptPaneHandle
      ? (ctx.preAdoptedStablePane?.owner.handle ??
        sleptPaneHandle ??
        runtime?.createPreAllocatedTerminalHandle() ??
        null)
      : null
  if (shouldRefreshAgentTeamsEnv && ctx.preAllocatedHandle && runtime) {
    // Agent Teams tokens are process-local; regenerate them for the new leader PTY.
    const prepared = await runtime.prepareClaudeAgentTeamsLeaderForHandle({
      handle: ctx.preAllocatedHandle,
      baseEnv: ctx.baseEnv ?? {}
    })
    ctx.agentTeamsLeaderHandle = ctx.preAllocatedHandle
    ctx.baseEnv = {
      ...ctx.baseEnv,
      ...prepared.env
    }
    if (args.launchConfig) {
      ctx.effectiveLaunchConfig = {
        ...args.launchConfig,
        agentEnv: {
          ...args.launchConfig.agentEnv,
          ...prepared.env
        }
      }
    }
  }
  ctx.requestedAgentTeamsPath = ctx.baseEnv?.ORCA_AGENT_TEAMS_TEAM_ID
    ? ctx.baseEnv[resolvePathEnvKey(ctx.baseEnv, process.platform)]
    : undefined
  ctx.agentTeamsEnvToDelete = shouldRefreshAgentTeamsEnv ? ['TERM_PROGRAM'] : undefined
  stampPtySpawnPaneEnv(ctx.baseEnv, {
    // Renderer keys select bookkeeping, while environment identity must name this spawn's actual pane.
    pane: ctx.stablePaneKey
      ? {
          paneKey: ctx.stablePaneKey,
          tabId: typeof args.tabId === 'string' ? args.tabId : undefined,
          worktreeId: typeof args.worktreeId === 'string' ? args.worktreeId : undefined
        }
      : null,
    jcodeRuntimeDir:
      ctx.baseEnv && ctx.stablePaneKey
        ? await selectWindowJcodeRuntimeDir(ctx.stablePaneKey, ctx.isDaemonHostSpawn)
        : undefined
  })
  ctx.validatedPaneKey = ctx.stablePaneKey
  // Tab/leaf metadata still identifies the pane when its supplied ORCA_PANE_KEY was unproved.
  ctx.reservationPaneKey = ctx.metadataPaneKey ?? ctx.validatedPaneKey
  ctx.validatedLeafId = ctx.verifiedLeafId ?? ctx.metadataLeafId
  ctx.spawnTiming.mark('pane_env')
  await assemblePtyIpcSpawnCodexEnv(ctx)
  await prepareAntigravityAccountForLaunch({
    launchAgent: args.launchAgent,
    command: args.command ?? args.launchConfig?.agentCommand,
    connectionId: args.connectionId,
    isWsl: ctx.codexSelectionTarget.runtime === 'wsl',
    env: ctx.spawnEnv ?? ctx.baseEnv,
    envToDelete: args.envToDelete
  })
  const antigravityAccountProxy = await resolveAntigravityPtyProxyForLaunch({
    launchAgent: args.launchAgent,
    command: args.command ?? args.launchConfig?.agentCommand,
    connectionId: args.connectionId,
    isWsl: ctx.codexSelectionTarget.runtime === 'wsl',
    wslDistro:
      ctx.codexSelectionTarget.runtime === 'wsl' ? ctx.codexSelectionTarget.wslDistro : null,
    env: ctx.spawnEnv ?? ctx.baseEnv,
    envToDelete: args.envToDelete
  })
  if (antigravityAccountProxy) {
    const targetEnv = ctx.spawnEnv ?? ctx.baseEnv ?? {}
    const proxied = applyAntigravityAccountProxyEnv(
      targetEnv,
      ctx.combinedEnvToDelete ?? args.envToDelete ?? [],
      antigravityAccountProxy,
      process.platform
    )
    if (ctx.spawnEnv) {
      ctx.spawnEnv = proxied.env
    } else {
      ctx.baseEnv = proxied.env
    }
    if (proxied.envToDelete.length > 0) {
      ctx.combinedEnvToDelete = proxied.envToDelete
    }
  }
}

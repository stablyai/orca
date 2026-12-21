import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import { wslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import { discoverPluginSkillSources as discoverWorkspacePluginSkillSources } from './plugin-skill-sources'
import { discoverPiPackageSkillSources } from './pi-package-skill-sources'
import { resolvePiAgentDir } from './pi-package-source-path'
import { stablePathId } from './skill-discovery-classification'
import type { SkillScanRoot } from './skill-discovery-sources'
import {
  isOnStoppedWslDistro,
  stoppedPluginMetadataDirs,
  stoppedPluginRoot
} from './skill-discovery-stopped-wsl-roots'

function stoppedPiPackageRoot(pathValue: string): SkillScanRoot {
  return {
    id: `pi-package-${stablePathId(pathValue)}`,
    label: 'Pi packages',
    path: pathValue,
    sourceKind: 'plugin',
    providers: ['agent-skills'],
    owner: 'pi'
  }
}

export async function discoverPluginSkillSources(args: {
  homeDir: string
  claudeConfigDir: string
  pluginCwd?: string
  gateStopped: boolean
  mayReadStopped: (path: string) => boolean
  includePlugins: boolean
  signal?: AbortSignal
}): Promise<{ roots: SkillScanRoot[]; unavailable: SkillScanRoot[] }> {
  if (!args.includePlugins) {
    return { roots: [], unavailable: [] }
  }
  const isPathStopped = async (pathValue: string): Promise<boolean> =>
    args.gateStopped &&
    !args.mayReadStopped(pathValue) &&
    wslDistroForPath(pathValue) !== null &&
    (await isOnStoppedWslDistro(pathValue))

  const unavailable: SkillScanRoot[] = []
  const stoppedMetadata = await waitForPromiseWithSignal(
    stoppedPluginMetadataDirs([args.pluginCwd, args.claudeConfigDir], args.mayReadStopped),
    args.signal
  )
  unavailable.push(...[...stoppedMetadata].map(stoppedPluginRoot))
  const pluginCwdStopped = args.pluginCwd !== undefined && stoppedMetadata.has(args.pluginCwd)
  if (args.pluginCwd && pluginCwdStopped) {
    unavailable.push(stoppedPiPackageRoot(args.pluginCwd))
  }
  args.signal?.throwIfAborted()
  const piAgentDir = resolvePiAgentDir({ homeDir: args.homeDir })
  const userPiStopped = await waitForPromiseWithSignal(isPathStopped(piAgentDir), args.signal)
  if (userPiStopped) {
    unavailable.push(stoppedPiPackageRoot(piAgentDir))
  }
  const activeCwd = args.pluginCwd && !pluginCwdStopped ? args.pluginCwd : undefined
  const [workspacePluginRoots, piRoots] = await waitForPromiseWithSignal(
    Promise.all([
      discoverWorkspacePluginSkillSources({
        homeDir: args.homeDir,
        claudeConfigDir: stoppedMetadata.has(args.claudeConfigDir) ? null : args.claudeConfigDir,
        ...(activeCwd ? { cwd: activeCwd } : {}),
        signal: args.signal
      }),
      discoverPiPackageSkillSources({
        homeDir: args.homeDir,
        ...(activeCwd ? { cwd: activeCwd } : {}),
        ...(userPiStopped ? { skipUserSettings: true } : {}),
        isPathBlocked: isPathStopped,
        unavailableOut: unavailable,
        signal: args.signal
      })
    ]),
    args.signal
  )
  return { roots: [...workspacePluginRoots, ...piRoots], unavailable }
}

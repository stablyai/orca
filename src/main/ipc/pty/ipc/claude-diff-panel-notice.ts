import { isRemoteRuntimePtyId } from '../../../../shared/remote-runtime/remote-runtime-pty-id'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { getPtyIpc } from '../pty-host-bindings'
import { parseAppSshPtyId } from '../../../../shared/remote-runtime/ssh/ssh-pty-id'
import { claudeDiffPanelMayAutoOpen } from '../../../claude/configuration/claude-diff-panel-auto-open'
import { probeRecentClaudeCliVersion } from '../../../claude/cli-capabilities/claude-hook-event-versions'
import {
  getClaudeProfileRouter,
  readyClaudeProfileEnvironment
} from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { resolveClaudeCommandAsync } from '../../../codex-cli/command'
import { ptyOwnership } from '../provider/ownership-state'
import { tryGetProviderForPty } from '../provider/registry'

type Deps = { getLocalPtyProviderStartupPromise: () => Promise<void> | undefined }

export function installPtyClaudeDiffPanelNoticeIpcHandler(deps: Deps): void {
  getPtyIpc().handle(
    'pty:claudeDiffPanelMayAutoOpen',
    async (_event, args: { id: unknown; target?: unknown }): Promise<boolean> => {
      const id = args?.id
      // WSL/SSH Claude config belongs to the execution host.
      if (
        typeof id !== 'string' ||
        !isHostTarget(args?.target) ||
        isRemoteRuntimePtyId(id) ||
        parseAppSshPtyId(id) ||
        (ptyOwnership.get(id) ?? LOCAL_EXECUTION_HOST_ID) !== LOCAL_EXECUTION_HOST_ID
      ) {
        return false
      }
      try {
        // Restored daemon IDs are not owned by the pre-swap provider.
        await deps.getLocalPtyProviderStartupPromise()
        const [version, size, profile] = await Promise.all([
          resolveClaudeCommandAsync().then((command) => probeRecentClaudeCliVersion(command)),
          tryGetProviderForPty(id)?.getAppliedSize?.(id) ?? null,
          readyClaudeProfileEnvironment()
        ])
        return await claudeDiffPanelMayAutoOpen({
          configDirEnv: profile
            ? (getClaudeProfileRouter()?.routedHome() ?? profile.userConfigDir())
            : process.env.CLAUDE_CONFIG_DIR?.trim() || undefined,
          version,
          cols: size?.cols ?? null
        })
      } catch {
        return false
      }
    }
  )
}

function isHostTarget(value: unknown): boolean {
  return (
    typeof value === 'object' && value !== null && 'runtime' in value && value.runtime === 'host'
  )
}

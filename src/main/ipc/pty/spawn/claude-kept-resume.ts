import { RESUME_COMMAND_REQUIRED } from '../../../../shared/terminal/pty/lifecycle/pane-attach-only-view'
import { withoutInheritedClaudeConfigDir } from '../../../claude/structured/launch/claude-config-dir-pin'
import { coldRestoreSource } from '../../../pty/host-env/saved-resume-admission'
import { savedResumeRecord } from '../../../pty/host-env/saved-resume-record'
import type { PtySpawnOperationState } from './spawn-operation-state'
import { dirname } from 'node:path'
import * as folders from '../../../../shared/agent-accounts/claude/claude-pane-account-folder'
import type { AgentStartupShell } from '../../../../shared/agent-launch/startup/tui-agent-startup-shell'
import { SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV as sequence } from '../../../../shared/agent-launch/startup/setup-agent-sequencing'
import { nameLocalTypedLineShell } from '../../../runtime/terminal/launch/agent-launch-typed-line-shell'
import * as sessions from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { claudeProfileHomeAccountId } from '../../../claude-accounts/profiles/claude-profile-paths'
import * as profiles from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import * as chats from '../../../claude/structured/launch/claude-chat-account'
import { manualAccountMovesEnabled } from '../../../runtime/agent-session/launch/structured-agent-account-route'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { PtyIpcSpawnState } from '../ipc/spawn-state'
import type { RuntimePtySpawnState } from '../runtime/spawn-state'
import type { PtySpawnOptions } from '../../../providers/pty/provider-contract'

type State = PtyIpcSpawnState | RuntimePtySpawnState
type Reason = 'removed' | 'signed_out' | 'cannot_check'

class ClaudeResumeAccountError extends Error {
  constructor(readonly reason: Reason) {
    super(`claude_resume_account_${reason}`)
  }
}

function transcriptOwner(router: ClaudeProfileRouter, path: string | undefined) {
  const dir = folders.claudeTranscriptConfigDir(path)
  if (!dir) {
    return
  }
  const id = claudeProfileHomeAccountId(dirname(dirname(router.pointerPath)), dir)
  const matches = router.savedAccounts().filter((row) => {
    const folder = folders.resolveClaudePaneFolder(path, [row], undefined, process.platform)
    return row.managedAuthRuntime !== 'wsl' && (row.id === id || folder?.kind === 'account')
  })
  if (matches.length > 1) {
    return
  }
  const system =
    folders.claudeConfigFolderKey(dir) === folders.claudeConfigFolderKey(router.systemDefaultHome())
  return matches[0]?.id ?? id ?? (system ? null : undefined)
}

async function ownerOf(
  router: ClaudeProfileRouter,
  runtime: OrcaRuntimeService | undefined,
  session: sessions.AgentProviderSessionMetadata
) {
  const rows = runtime?.getAgentRowsForProviderSession('claude', session) ?? []
  const owners = new Set<string | null | undefined>()
  if (rows.length && runtime) {
    const terminal = runtime.getAutomaticSwitchRuntime().adapters.get('claude')?.terminal
    if ((await terminal?.warm?.()) === false) {
      throw new ClaudeResumeAccountError('cannot_check')
    }
    for (const row of rows) {
      if (row.connectionId || row.structuredHost || row.providerSession?.id !== session.id) {
        continue
      }
      const pane = terminal?.paneForKey?.(row.paneKey)
      const identity =
        pane?.session?.id === session.id
          ? pane
          : row.paneSleep && {
              paneKey: row.paneKey,
              pty: { ...row.paneSleep, incarnationId: row.paneSleep.incarnationId ?? null },
              session: row.providerSession
            }
      const path = identity?.session?.transcriptPath ?? row.providerSession.transcriptPath
      const known = identity && terminal?.resumePaneAccount?.(identity)
      owners.add(known === undefined ? transcriptOwner(router, path) : known)
    }
  }
  owners.delete(undefined)
  return owners.size
    ? owners.size === 1
      ? [...owners][0]
      : undefined
    : transcriptOwner(router, session.transcriptPath)
}

async function prepareKept(
  runtime: OrcaRuntimeService | undefined,
  router: ClaudeProfileRouter,
  session: sessions.AgentProviderSessionMetadata,
  env: Record<string, string> = {},
  retry = true
): Promise<State['claudeAuth'] | undefined> {
  const { host, hostPick } = router.hostSelection()
  if (!hostPick?.keep) {
    return
  }
  try {
    const terminalOwner = await ownerOf(router, runtime, session)
    if (terminalOwner === undefined) {
      return
    }
    const source = { terminalOwner }
    const inherited = withoutInheritedClaudeConfigDir(process.env)
    const prepared = await chats.claudeChatSidecar(source, { ...inherited, ...env }).catch(() => {
      throw new ClaudeResumeAccountError(chats.claudeChatAccount(source)?.reason ?? 'cannot_check')
    })
    if (!prepared) {
      return
    }
    const configDir = prepared.home
    const envPatch = router.terminalEnv()
    return {
      configDir,
      provenance: terminalOwner === null ? 'system' : `profile:${terminalOwner}`,
      envPatch,
      validateResume: () => {
        const next = chats.claudeChatAccount(source)
        if (!next || next.selected) {
          return undefined
        }
        if (next.reason || next.home() !== configDir) {
          throw new ClaudeResumeAccountError(next.reason ?? 'cannot_check')
        }
        return prepared.env.CLAUDE_CONFIG_DIR ?? null
      }
    }
  } catch (error) {
    if (retry && router.hostSelection().host !== host) {
      return prepareKept(runtime, router, session, env, false)
    }
    throw error instanceof ClaudeResumeAccountError
      ? error
      : new ClaudeResumeAccountError('cannot_check')
  }
}

// A gone terminal can return a fresh shell before the window builds its resume command.
export async function prepareColdClaudeShell(ctx: PtySpawnOperationState, paneKey?: string | null) {
  const { args } = ctx
  const { runtime, store } = ctx.deps
  const skip = args.launchAgent || args.command || args.connectionId || ctx.expectedWslDistro
  if (skip || !paneKey || !runtime || !manualAccountMovesEnabled('claude')) {
    return
  }
  const router = profiles.getClaudeProfileRouter()
  const saved = savedResumeRecord(store, paneKey)
  const source = coldRestoreSource(runtime, paneKey, saved)
  if (router && source?.agent === 'claude') {
    const auth = await prepareKept(runtime, router, source.providerSession, args.env)
    if (auth) {
      throw new Error(RESUME_COMMAND_REQUIRED)
    }
  }
}

export async function prepareClaudeTerminal(ctx: State) {
  const { args, codexSelectionTarget: target } = ctx
  if (
    args.launchAgent === 'claude' &&
    args.resumeProviderSession &&
    !args.connectionId &&
    !ctx.preAdoptedStablePane &&
    !ctx.expectedWslDistro &&
    target.runtime !== 'wsl' &&
    !('assertManualResume' in args && args.assertManualResume) &&
    manualAccountMovesEnabled('claude')
  ) {
    const router = profiles.getClaudeProfileRouter()
    const session = sessions.normalizeAgentProviderSession(args.resumeProviderSession)
    const kept =
      router && session && (await prepareKept(ctx.deps.runtime, router, session, args.env))
    if (kept) {
      ctx.claudeAuth = kept
      return
    }
  }
  args.env = profiles.withClaudeProfileTerminalEnv(args.env, target)
  ctx.claudeAuth =
    ctx.isClaudeLaunch && ctx.deps.prepareClaudeAuth
      ? await ctx.deps.prepareClaudeAuth(target)
      : null
}

export function pinClaudeResume(
  options: PtySpawnOptions,
  auth: State['claudeAuth'],
  shell: AgentStartupShell,
  defaultShellSetting?: string
) {
  if (!auth?.validateResume || options.launchAgent !== 'claude') {
    return
  }
  const home = auth.validateResume()
  const env = (options.env ??= {})
  if (home === undefined) {
    return
  }
  const command = env[sequence] || options.command
  if (!command) {
    throw new Error(RESUME_COMMAND_REQUIRED)
  }
  env.ORCA_CLAUDE_RESUME_HOME = home ?? ''
  const remove = 'ORCA_CLAUDE_PROFILE_POINTER ORCA_CLAUDE_INJECTED_CONFIG_DIR'
  let line: string
  if (shell === 'cmd') {
    const setHome = home
      ? 'set "CLAUDE_CODE_OAUTH_TOKEN=" & set "CLAUDE_CONFIG_DIR=!ORCA_CLAUDE_RESUME_HOME!"'
      : 'set "CLAUDE_CONFIG_DIR="'
    line = `cmd.exe /d /v:on /s /c "${setHome} & ${command}"`
  } else if (shell === 'powershell') {
    const token = home ? '$env:CLAUDE_CODE_OAUTH_TOKEN=$null;' : ''
    line = `& { $names='CLAUDE_CONFIG_DIR','CLAUDE_CODE_OAUTH_TOKEN','ORCA_CLAUDE_PROFILE_POINTER','ORCA_CLAUDE_INJECTED_CONFIG_DIR'; $old=@{}; foreach($n in $names){$old[$n]=[Environment]::GetEnvironmentVariable($n)}; try { $env:ORCA_CLAUDE_PROFILE_POINTER=$null; $env:ORCA_CLAUDE_INJECTED_CONFIG_DIR=$null; ${token} $env:CLAUDE_CONFIG_DIR=${home ? '$env:ORCA_CLAUDE_RESUME_HOME' : '$null'}; ${command} } finally { foreach($n in $names){[Environment]::SetEnvironmentVariable($n,$old[$n])} } }`
  } else {
    const name = nameLocalTypedLineShell({
      isRemote: false,
      shellOverride: options.shellOverride,
      defaultShellSetting
    })
    if (name === 'fish') {
      const setup = home
        ? 'set -lx ORCA_CLAUDE_PROFILE_POINTER ""; set -lx CLAUDE_CONFIG_DIR "$ORCA_CLAUDE_RESUME_HOME"; set -lx CLAUDE_CODE_OAUTH_TOKEN'
        : 'set -lx ORCA_CLAUDE_PROFILE_POINTER /dev/null; set -lx CLAUDE_CONFIG_DIR ""; set -lx ORCA_CLAUDE_USER_CONFIG_DIR ""'
      line = `begin; ${setup}; ${command}; end`
    } else {
      const setup = home
        ? 'unset CLAUDE_CODE_OAUTH_TOKEN; export CLAUDE_CONFIG_DIR="$ORCA_CLAUDE_RESUME_HOME"'
        : 'unset CLAUDE_CONFIG_DIR'
      line = `(unset ${remove}; ${setup}; ${command})`
    }
  }
  if (env[sequence]) {
    env[sequence] = line
  } else {
    options.command = line
  }
}

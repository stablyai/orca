import { customCliNamesClaudeFolder } from '../../../claude-accounts/runtime-auth/pane-launch-account'
import {
  RESUME_COMMAND_REQUIRED,
  resumeAccountErrors
} from '#shared/terminal/pty/lifecycle/pane-attach-only-view'
import { withoutInheritedClaudeConfigDir } from '../../../claude/structured/launch/claude-config-dir-pin'
import { coldRestoreSource } from '../../../pty/host-env/saved-resume-admission'
import { savedResumeRecord } from '../../../pty/host-env/saved-resume-record'
import type { PtySpawnOperationState } from './spawn-operation-state'
import { dirname } from 'node:path'
import * as folders from '#shared/agent-accounts/claude/claude-pane-account-folder'
import {
  tokenizeStartupCommand,
  quoteStartupArg,
  type AgentStartupShell
} from '#shared/agent-launch/startup/tui-agent-startup-shell'
import { SETUP_AGENT_SEQUENCE_STARTUP_COMMAND_ENV as sequence } from '#shared/agent-launch/startup/setup-agent-sequencing'
import { nameLocalTypedLineShell } from '../../../runtime/terminal/launch/agent-launch-typed-line-shell'
import * as sessions from '#shared/agent-session/lifecycle/agent-session-resume'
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
type Reason = keyof typeof resumeAccountErrors

class ClaudeResumeAccountError extends Error {
  constructor(readonly reason: Reason) {
    super(resumeAccountErrors[reason])
  }
}

export function transcriptOwner(router: ClaudeProfileRouter, path: string | undefined) {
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
  const rows = runtime?.parts.agents.getAgentRowsForProviderSession('claude', session) ?? []
  const owners = new Set<string | null | undefined>()
  if (rows.length && runtime) {
    const terminal = runtime.parts.usageLimits
      .getAutomaticSwitchRuntime()
      .adapters.get('claude')?.terminal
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
  if (owners.size > 1) {
    throw new ClaudeResumeAccountError('cannot_check')
  }
  return owners.size ? [...owners][0] : transcriptOwner(router, session.transcriptPath)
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
    return {
      configDir,
      provenance: terminalOwner === null ? 'system' : `profile:${terminalOwner}`,
      envPatch: router.terminalEnv(),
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
  if (customCliNamesClaudeFolder(args.env, target)) {
    ctx.claudeAuth = null
    return
  }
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
  const managed = auth.provenance !== 'system'
  env.ORCA_CLAUDE_RESUME_HOME = home ?? '-'
  if (env[sequence]) {
    shell = process.platform === 'win32' ? 'powershell' : 'posix'
  }
  let line: string
  if (shell === 'cmd') {
    const parsed = tokenizeStartupCommand(command, 'cmd')
    if (
      !parsed.ok ||
      !parsed.tokens.length ||
      parsed.spans.some(({ start, end, divergesFromShell }) => {
        const raw = command.slice(start, end)
        return (
          divergesFromShell ||
          (raw.includes('"') && !/^"(?:[^"]|"")*"$/.test(raw) && !raw.includes('^%'))
        )
      }) ||
      /[\r\n]/.test(command) ||
      /%[^%]+%|["\r\n]/.test(home ?? '')
    ) {
      throw new ClaudeResumeAccountError('cannot_check')
    }
    // Quoting a bare batch launcher can make cmd resolve its %~dp0 against the workspace.
    const quoted = parsed.tokens
      .map((word, i) =>
        i === 0 && word && !/[\s"&|<>^()%!]/.test(word) ? word : quoteStartupArg(word, 'cmd')
      )
      .join(' ')
    if (/%[^%]+%/.test(quoted) || quoted.length > 3700) {
      throw new ClaudeResumeAccountError('cannot_check')
    }
    // Only the separators need escaping in the outer shell. Both shells see the same quoted argv.
    const token = managed ? 'set "CLAUDE_CODE_OAUTH_TOKEN=" ^& ' : ''
    const dir = home ? '%ORCA_CLAUDE_RESUME_HOME%' : ''
    line = `if defined ORCA_CLAUDE_RESUME_HOME (cmd.exe /d /v:off /c ${token}set "CLAUDE_CONFIG_DIR=${dir}" ^& set "ORCA_CLAUDE_INJECTED_CONFIG_DIR=${dir}" ^& ${quoted} & set "ORCA_CLAUDE_RESUME_HOME=") else (${quoted})`
  } else if (shell === 'powershell') {
    const token = managed ? '$env:CLAUDE_CODE_OAUTH_TOKEN=$null;' : ''
    line = `& { $names='CLAUDE_CONFIG_DIR','CLAUDE_CODE_OAUTH_TOKEN','ORCA_CLAUDE_PROFILE_POINTER','ORCA_CLAUDE_INJECTED_CONFIG_DIR'; $old=@{}; foreach($n in $names){$old[$n]=[Environment]::GetEnvironmentVariable($n)}; try { if($env:ORCA_CLAUDE_RESUME_HOME){ $env:ORCA_CLAUDE_PROFILE_POINTER=$null; ${token} $env:CLAUDE_CONFIG_DIR=${home ? '$env:ORCA_CLAUDE_RESUME_HOME' : '$null'}; $env:ORCA_CLAUDE_INJECTED_CONFIG_DIR=$env:CLAUDE_CONFIG_DIR; Remove-Item Env:ORCA_CLAUDE_RESUME_HOME -ea 0 }; ${command} } finally { foreach($n in $names){ if($null -eq $old[$n]){Remove-Item -LiteralPath "Env:$n" -ea 0}else{[Environment]::SetEnvironmentVariable($n,$old[$n])} } } }`
  } else {
    const shellOverride = options.shellOverride
    const name =
      env[sequence] || process.platform === 'win32'
        ? 'bash'
        : nameLocalTypedLineShell({
            isRemote: false,
            shellOverride,
            defaultShellSetting
          })
    if (name === 'fish') {
      const setup = home
        ? `set -lx ORCA_CLAUDE_PROFILE_POINTER ""; set -lx CLAUDE_CONFIG_DIR "$ORCA_CLAUDE_RESUME_HOME"; set -lx ORCA_CLAUDE_INJECTED_CONFIG_DIR "$CLAUDE_CONFIG_DIR"; ${managed ? 'set -lx CLAUDE_CODE_OAUTH_TOKEN;' : ''}`
        : 'set -lx ORCA_CLAUDE_PROFILE_POINTER /dev/null; set -lx CLAUDE_CONFIG_DIR ""; set -lx ORCA_CLAUDE_USER_CONFIG_DIR "";'
      line = `if test -n "$ORCA_CLAUDE_RESUME_HOME"; ${setup} set -e ORCA_CLAUDE_RESUME_HOME; ${command}; else; ${command}; end`
    } else {
      if (!name || !['bash', 'sh', 'zsh', 'dash', 'ksh'].includes(name)) {
        throw new ClaudeResumeAccountError('cannot_check')
      }
      const setup = home
        ? `${managed ? 'unset CLAUDE_CODE_OAUTH_TOKEN; ' : ''}export CLAUDE_CONFIG_DIR="$__orca_home" ORCA_CLAUDE_INJECTED_CONFIG_DIR="$__orca_home"`
        : 'unset CLAUDE_CONFIG_DIR ORCA_CLAUDE_INJECTED_CONFIG_DIR'
      line = `__orca_home="\${ORCA_CLAUDE_RESUME_HOME:-}"; unset ORCA_CLAUDE_RESUME_HOME; (if [ -n "$__orca_home" ]; then unset ORCA_CLAUDE_PROFILE_POINTER; ${setup}; fi; ${command})`
    }
  }
  if (env[sequence]) {
    env[sequence] = line
  } else {
    options.command = line
  }
}

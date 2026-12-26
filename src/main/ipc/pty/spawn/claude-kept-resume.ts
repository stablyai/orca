import { coldRestoreSource } from '../../../pty/host-env/saved-resume-admission'
import { savedResumeRecord } from '../../../pty/host-env/saved-resume-record'
import type { PtySpawnOperationState } from './spawn-operation-state'
import { dirname } from 'node:path'
import * as folders from '../../../../shared/agent-accounts/claude/claude-pane-account-folder'
import { CLAUDE_INJECTED_CONFIG_DIR_ENV } from '../../../../shared/agent-accounts/claude/claude-profile-routing'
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
    const prepared = await chats.claudeChatSidecar(source, env).catch(() => {
      throw new ClaudeResumeAccountError(chats.claudeChatAccount(source)?.reason ?? 'cannot_check')
    })
    if (!prepared) {
      return
    }
    const configDir = prepared.home
    const envPatch = {
      ...router.terminalEnv(),
      CLAUDE_CONFIG_DIR: configDir,
      [CLAUDE_INJECTED_CONFIG_DIR_ENV]: configDir
    }
    return {
      configDir,
      provenance: terminalOwner === null ? 'system' : `profile:${terminalOwner}`,
      envPatch,
      validateResume: () => {
        const next = chats.claudeChatAccount(source)
        if (!next || next.selected) {
          return router.terminalEnv()
        }
        if (next.reason || next.home() !== configDir) {
          throw new ClaudeResumeAccountError(next.reason ?? 'cannot_check')
        }
        return {
          ...envPatch,
          ORCA_CLAUDE_AFTER_RESUME: router.routedHome() ?? router.systemDefaultHome(),
          ORCA_CLAUDE_RESUME_ID: session.id,
          ORCA_CLAUDE_RESUME_HOME: configDir
        }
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
      if (/cmd(\.exe)?$/i.test(ctx.spawnOptions.shellOverride ?? '')) {
        throw new ClaudeResumeAccountError('cannot_check')
      }
      const prior = ctx.applyTeamRules
      ctx.applyTeamRules = (options) => {
        prior?.(options)
        pinClaudeResume(options, auth)
      }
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

export function pinClaudeResume(options: PtySpawnOptions, auth: State['claudeAuth']) {
  if (!auth?.validateResume) {
    return
  }
  const env = (options.env ??= {})
  delete env.CLAUDE_CONFIG_DIR
  delete env[CLAUDE_INJECTED_CONFIG_DIR_ENV]
  delete env.ORCA_CLAUDE_RESUME_HOME
  delete env.ORCA_CLAUDE_RESUME_ID
  Object.assign(env, auth.validateResume())
  if (env.ORCA_CLAUDE_RESUME_HOME) {
    delete env.CLAUDE_CODE_OAUTH_TOKEN
    options.envToDelete = [...new Set([...(options.envToDelete ?? []), 'CLAUDE_CODE_OAUTH_TOKEN'])]
  }
}

import { coldRestoreSource } from '../../../pty/host-env/saved-resume-admission'
import { savedResumeRecord } from '../../../pty/host-env/saved-resume-record'
import type { PtySpawnOperationState } from './spawn-operation-state'
import { dirname } from 'node:path'
import {
  claudeTranscriptConfigDir,
  resolveClaudePaneFolder
} from '../../../../shared/agent-accounts/claude/claude-pane-account-folder'
import {
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_INJECTED_CONFIG_DIR_ENV
} from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import {
  normalizeAgentProviderSession,
  type AgentProviderSessionMetadata
} from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { claudeProfileHomeAccountId } from '../../../claude-accounts/profiles/claude-profile-paths'
import {
  getClaudeProfileRouter,
  withClaudeProfileTerminalEnv
} from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { checkClaudeTarget } from '../../../claude/structured/launch/claude-launch-account'
import {
  keepsClaudeOwner,
  manualAccountMovesEnabled
} from '../../../runtime/agent-session/launch/structured-agent-account-route'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { PtyIpcSpawnState } from '../ipc/spawn-state'
import type { RuntimePtySpawnState } from '../runtime/spawn-state'
import type { PtySpawnOptions } from '../../../providers/pty/provider-contract'

type State = PtyIpcSpawnState | RuntimePtySpawnState
type Reason = 'removed' | 'signed_out' | 'cannot_check' | 'selection_changed'

class ClaudeResumeAccountError extends Error {
  constructor(readonly reason: Reason) {
    super(`claude_resume_account_${reason}`)
  }
}

function transcriptOwner(router: ClaudeProfileRouter, path: string | undefined) {
  const dir = claudeTranscriptConfigDir(path)
  if (!dir) {
    return
  }
  const id = claudeProfileHomeAccountId(dirname(dirname(router.pointerPath)), dir)
  const matches = router
    .savedAccounts()
    .filter(
      (row) =>
        row.managedAuthRuntime !== 'wsl' &&
        (row.id === id ||
          resolveClaudePaneFolder(path, [row], undefined, process.platform)?.kind === 'account')
    )
  if (matches.length > 1) {
    return
  }
  if (!matches.length && id) {
    throw new ClaudeResumeAccountError('removed')
  }
  return matches[0]?.id
}

async function terminalOwner(
  router: ClaudeProfileRouter,
  runtime: OrcaRuntimeService | undefined,
  session: AgentProviderSessionMetadata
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
      const fromFolder = () => (row.providerSessionOnly ? undefined : transcriptOwner(router, path))
      owners.add(
        identity && terminal?.resumePaneAccount
          ? terminal.resumePaneAccount(identity, fromFolder)
          : fromFolder()
      )
    }
  }
  if (!owners.size) {
    return transcriptOwner(router, session.transcriptPath)
  }
  return owners.size === 1 ? [...owners][0] : undefined
}

function requireAccount(router: ClaudeProfileRouter, id: string) {
  const saved = router.savedAccount(id)
  if (!saved || saved.managedAuthRuntime === 'wsl') {
    throw new ClaudeResumeAccountError('removed')
  }
  if (saved.signedOutAt !== undefined) {
    throw new ClaudeResumeAccountError('signed_out')
  }
}

async function prepareKept(
  runtime: OrcaRuntimeService | undefined,
  router: ClaudeProfileRouter,
  session: AgentProviderSessionMetadata
) {
  const { host, hostPick } = router.hostSelection()
  if (!keepsClaudeOwner(host, hostPick)) {
    return
  }
  const accountId = await terminalOwner(router, runtime, session)
  if (accountId == null) {
    return
  }
  const current = () => {
    const next = router.hostSelection()
    return (
      getClaudeProfileRouter() === router &&
      next.host === host &&
      keepsClaudeOwner(next.host, next.hostPick)
    )
  }
  const check = () => {
    if (!current()) {
      throw new ClaudeResumeAccountError('selection_changed')
    }
    requireAccount(router, accountId)
  }
  check()
  try {
    const home = await router.prepareAccount(accountId, 'launch')
    await checkClaudeTarget({ accountId, current }, router, { route: 'managed', accountId, home })
    check()
    return {
      configDir: home,
      provenance: `profile:${accountId}`,
      envPatch: { CLAUDE_CONFIG_DIR: home, [CLAUDE_INJECTED_CONFIG_DIR_ENV]: home },
      validateResume: check
    }
  } catch {
    check()
    throw new ClaudeResumeAccountError('cannot_check')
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
  const router = getClaudeProfileRouter()
  const saved = savedResumeRecord(store, paneKey)
  const source = coldRestoreSource(runtime.getAgentProviderSessionRows(), paneKey, saved)
  if (router && source?.agent === 'claude') {
    const auth = await prepareKept(runtime, router, source.providerSession)
    if (auth) {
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
    const router = getClaudeProfileRouter()
    const session = normalizeAgentProviderSession(args.resumeProviderSession)
    const kept = router && session && (await prepareKept(ctx.deps.runtime, router, session))
    if (kept) {
      ctx.claudeAuth = kept
      return
    }
  }
  args.env = withClaudeProfileTerminalEnv(args.env, target)
  ctx.claudeAuth =
    ctx.isClaudeLaunch && ctx.deps.prepareClaudeAuth
      ? await ctx.deps.prepareClaudeAuth(target)
      : null
}

export function pinClaudeResume(options: PtySpawnOptions, auth: State['claudeAuth']) {
  if (!auth?.validateResume) {
    return
  }
  auth.validateResume()
  const env = (options.env ??= {})
  const discard = [CLAUDE_PROFILE_POINTER_ENV, 'CLAUDE_CODE_OAUTH_TOKEN']
  const keys = new Set(['CLAUDE_CONFIG_DIR', CLAUDE_INJECTED_CONFIG_DIR_ENV, ...discard])
  for (const key of Object.keys(env)) {
    if (keys.has(key.toUpperCase())) {
      delete env[key]
    }
  }
  options.envToDelete = [
    ...(options.envToDelete ?? []).filter((key) => !keys.has(key.toUpperCase())),
    ...discard
  ]
  env.CLAUDE_CONFIG_DIR = auth.configDir
  env[CLAUDE_INJECTED_CONFIG_DIR_ENV] = auth.configDir
}

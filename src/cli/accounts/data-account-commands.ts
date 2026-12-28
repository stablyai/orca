import { mistralVibeAccountEnvironment } from '#shared/agent-launch/environment/mistral-vibe-account-environment'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { HandlerContext } from '../dispatch/dispatch'
import { REPEATED_FLAG_SEPARATOR } from '../arguments/args'
import { printResult } from '../output/command-result-output'
import { RuntimeClientError } from '../runtime/connection/types'
import { DATA_ACCOUNT_RUNTIME_CAPABILITY } from '../../shared/remote-runtime/protocol/account-runtime-capabilities'
import type { RuntimeStatus } from '../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  ManagedDataAccountProvider,
  ManagedDataAccountsState
} from '../../shared/agent-accounts/managed-account-types'
import {
  withInteractiveLoginCleanup,
  type InteractiveLoginSession
} from './interactive-login-interruption'
import { getWslAccountTarget } from './account-wsl-location'
import { formatDataAccounts } from './account-list-format'
import { writeSignInXdgOpen } from './sign-in-xdg-open'

export async function assertDataAccountsSupported(
  ctx: HandlerContext,
  provider?: ManagedDataAccountProvider
): Promise<void> {
  const status = await ctx.client.call<RuntimeStatus>('status.get')
  if (!status.result.capabilities?.includes(DATA_ACCOUNT_RUNTIME_CAPABILITY)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'Update or restart this Orca host to manage CLI accounts.'
    )
  }
  if (provider === 'muse' || provider === 'mistral-vibe') {
    // Older hosts advertise DATA_ACCOUNT_RUNTIME_CAPABILITY without newer providers.
    const snapshot =
      await ctx.client.call<Partial<Record<ManagedDataAccountProvider, ManagedDataAccountsState>>>(
        'accounts.listData'
      )
    if (!snapshot.result[provider]) {
      throw new RuntimeClientError(
        'incompatible_runtime',
        `Update or restart this Orca host to manage ${provider === 'muse' ? 'Muse' : 'Mistral Vibe'} accounts.`
      )
    }
  }
}

export async function addDataAccount(
  ctx: HandlerContext,
  provider: ManagedDataAccountProvider,
  login: (
    command: string,
    args: string[],
    extraEnv: Record<string, string>,
    json: boolean,
    session: InteractiveLoginSession,
    pathPrefix: string | null
  ) => Promise<void>
): Promise<void> {
  if (getWslAccountTarget(ctx.cwd)?.runtime === 'wsl') {
    throw new RuntimeClientError(
      'invalid_argument',
      'Run this command inside the WSL host runtime; Windows-hosted WSL account import is not supported.'
    )
  }
  if (provider === 'devin' && process.platform === 'win32') {
    // Windows Devin ignores XDG/APPDATA overrides, so a staged login would replace the System sign-in and capture nothing.
    throw new RuntimeClientError('unsupported', 'Managed accounts are unavailable on this host.')
  }
  const label = ctx.flags.get('label') ?? provider
  if (typeof label !== 'string' || !label.trim() || label.trim().length > 120) {
    throw new RuntimeClientError('invalid_argument', '--label must contain 1–120 characters.')
  }
  const integration = ctx.flags.get('integration')
  if (
    integration !== undefined &&
    (provider !== 'opencode' ||
      typeof integration !== 'string' ||
      !integration.trim() ||
      integration.trim().startsWith('-'))
  ) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--integration requires an OpenCode integration ID or name.'
    )
  }
  const loginOptions = readOpenCodeLoginOptions(ctx, provider)
  await assertDataAccountsSupported(ctx, provider)
  const directory = mkdtempSync(join(tmpdir(), `orca-account-add-${provider}-`))
  const session: InteractiveLoginSession = {
    child: null,
    registering: false,
    terminationPromise: null
  }
  const result = await withInteractiveLoginCleanup(
    session,
    async () => {
      rmSync(directory, { recursive: true, force: true })
    },
    async () => {
      const dataHome = join(directory, 'data')
      const configHome = join(directory, 'config')
      const stagedXdg = {
        XDG_DATA_HOME: dataHome,
        XDG_CONFIG_HOME: configHome,
        XDG_CACHE_HOME: join(directory, 'cache'),
        XDG_STATE_HOME: join(directory, 'state')
      }
      await login(
        provider === 'mistral-vibe' ? 'vibe-acp' : provider,
        provider === 'opencode'
          ? [
              'auth',
              'login',
              ...(typeof integration === 'string' ? [integration] : []),
              ...loginOptions,
              '--standalone'
            ]
          : provider === 'mistral-vibe'
            ? ['--setup']
            : provider === 'muse'
              ? ['login']
              : ['auth', 'login', '--force-manual-token-flow'],
        {
          ...(provider === 'mistral-vibe' ? mistralVibeAccountEnvironment(dataHome) : {}),
          ...stagedXdg,
          ...(provider === 'opencode'
            ? {
                OPENCODE_CONFIG_DIR: join(configHome, 'opencode'),
                OPENCODE_AUTH_CONTENT: '',
                OPENCODE_DB: 'opencode.db'
              }
            : provider === 'muse'
              ? {
                  TBH_CREDENTIAL_BACKEND: 'file',
                  META_API_KEY: '',
                  MUSE_NO_AUTO_UPDATE: '1',
                  MUSE_LAUNCHER_INSTALL: '0'
                }
              : {})
        },
        ctx.json,
        session,
        process.platform === 'linux'
          ? writeSignInXdgOpen(join(directory, 'bin'), Object.keys(stagedXdg))
          : null
      )
      session.registering = true
      return ctx.client.call<ManagedDataAccountsState>('accounts.addDataFromHome', {
        provider,
        sourceDataHome: dataHome,
        ...(provider === 'muse' ? { sourceConfigHome: configHome } : {}),
        label: label.trim()
      })
    }
  )
  printResult(result, ctx.json, (state) => formatDataAccounts(provider, state))
}

// Form answers can hold secrets, so failure messages show only their keys.
export function redactLoginAnswers(args: string[]): string[] {
  return args.map((arg, index) =>
    args[index - 1] === '--answer' ? `${arg.slice(0, arg.indexOf('=') + 1)}<redacted>` : arg
  )
}

export function rejectOpenCodeLoginFlagsForAgent(ctx: HandlerContext, agent: string): void {
  if (agent !== 'opencode' && (ctx.flags.has('method') || ctx.flags.has('answer'))) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--method and --answer are only supported with --agent opencode.'
    )
  }
}

function readOpenCodeLoginOptions(
  ctx: HandlerContext,
  provider: ManagedDataAccountProvider
): string[] {
  rejectOpenCodeLoginFlagsForAgent(ctx, provider)
  const method = ctx.flags.get('method')
  // A leading dash would let OpenCode parse the value as its own flag, such as --server.
  if (
    method !== undefined &&
    (typeof method !== 'string' || !method.trim() || method.trim().startsWith('-'))
  ) {
    throw new RuntimeClientError(
      'invalid_argument',
      '--method requires an OpenCode login method ID.'
    )
  }
  const answer = ctx.flags.get('answer')
  // Split without dropping empty entries so `--answer=` is rejected instead of skipped.
  const answers = typeof answer === 'string' ? answer.split(REPEATED_FLAG_SEPARATOR) : []
  if (
    answer !== undefined &&
    (answers.length === 0 || answers.some((a) => a.indexOf('=') < 1 || a.startsWith('-')))
  ) {
    throw new RuntimeClientError('invalid_argument', '--answer must be written as key=value.')
  }
  return [
    ...(typeof method === 'string' ? ['--method', method] : []),
    ...answers.flatMap((value) => ['--answer', value])
  ]
}

export async function listDataAccounts(ctx: HandlerContext, provider: unknown): Promise<void> {
  if (
    provider !== 'opencode' &&
    provider !== 'devin' &&
    provider !== 'muse' &&
    provider !== 'mistral-vibe'
  ) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Use --agent opencode, --agent devin, --agent muse, or --agent mistral-vibe.'
    )
  }
  await assertDataAccountsSupported(ctx)
  const result =
    await ctx.client.call<Partial<Record<ManagedDataAccountProvider, ManagedDataAccountsState>>>(
      'accounts.listData'
    )
  const state = result.result[provider]
  if (!state) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'Managed accounts are unavailable on this host.'
    )
  }
  printResult(result, ctx.json, () => formatDataAccounts(provider, state))
}

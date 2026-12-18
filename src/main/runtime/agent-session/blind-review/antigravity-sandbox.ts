import { writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import {
  BLIND_REVIEW_INSTRUCTIONS,
  BLIND_REVIEW_TIMEOUT_MS
} from '../../../../shared/rpc-contract/agent-blind-review-params'
import { resolveAcpLaunchCommandAsync } from '../../../acp/launch/acp-launch-command'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../antigravity/antigravity-acp-launch-spec'
import { assertHostCredentialAuthority } from '../../../antigravity/agy-launch-credential-authority'
import { AGY_HOST_SELECTION } from '../../../antigravity/agy-account-selection'
import { prepareAntigravityAccountForLaunch } from '../../../antigravity/native-account-launch'
import {
  agyHomeCanAuthWithoutGoogleLogin,
  agyHomeMayUseFileGateway
} from '../../../antigravity/agy-non-google-auth'
import { agySignsInWithPersonalGoogle } from '../../../antigravity/antigravity-host-acp'
import { savedChatAuthIsPersonal } from '../../../antigravity/antigravity-chat-auth-method'
import { createAntigravityHostCredentialBackend } from '../../../antigravity/native-credential-backend'
import type { AntigravityNativeCredential } from '../../../antigravity/native-credential-codec'
import type { ReviewLaunch } from './run-native-review'

export const REVIEW_AGENT = 'orca-review'
export const REVIEW_DIR = '/review'
const agent = `---
name: orca-review
description: Review the provided evidence.
tools: []
excludeDefaultComponents: true
commandExecutionPolicy: off
---
${BLIND_REVIEW_INSTRUCTIONS}
`
const settings = JSON.stringify({
  toolPermission: 'strict',
  allowNonWorkspaceAccess: false,
  permissions: {
    deny: ['command(*)', 'read_file(*)', 'write_file(*)', 'read_url(*)', 'execute_url(*)', 'mcp(*)']
  }
})

// Only this fixed script sees the login frame. No shell expansion of caller text.
const bootstrap = `umask 077
ulimit -c 0
[ "$(/agy --version </dev/null)" = 1.5.30 ] || exit 1
IFS= read -r login
printf '%s' "$login" > "$HOME/.gemini/antigravity-cli/antigravity-oauth-token"
unset login
exec /agy "$@"`

export function reviewAccessGrant(credential: AntigravityNativeCredential | null): string {
  if (
    !credential?.accessToken ||
    credential.authMethod !== 'consumer' ||
    credential.unified ||
    !credential.accessTokenExpiresAt ||
    credential.accessTokenExpiresAt <= Date.now() + BLIND_REVIEW_TIMEOUT_MS
  ) {
    throw new Error('A current personal Google login is required.')
  }
  return JSON.stringify({
    auth_method: 'consumer',
    token: {
      access_token: credential.accessToken,
      token_type: 'Bearer',
      expiry: new Date(credential.accessTokenExpiresAt).toISOString()
    }
  })
}

// Bind individual glibc files. Mounting /usr or even /lib would also expose unrelated
// host programs and data. An unsupported loader layout fails before the handshake.
function runtimeLibraries(): string[] {
  const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64'
  const loader =
    process.arch === 'arm64' ? '/lib/ld-linux-aarch64.so.1' : '/lib64/ld-linux-x86-64.so.2'
  const names = [
    'libc.so.6',
    'libresolv.so.2',
    'libpthread.so.0',
    'libm.so.6',
    'libdl.so.2',
    'librt.so.1'
  ]
  const locations = ['/lib', '/lib64', `/lib/${arch}-linux-gnu`]
  return [
    '--ro-bind',
    loader,
    loader,
    ...locations.flatMap((dir) =>
      names.flatMap((name) => {
        const path = join(dir, name)
        return ['--ro-bind-try', path, path]
      })
    )
  ]
}

function antigravitySandboxArgs(
  program: string,
  definition: string,
  model: string,
  effort: ReviewLaunch['effort']
): string[] {
  return [
    '--unshare-all',
    '--unshare-user',
    '--share-net',
    '--disable-userns',
    '--cap-drop',
    'ALL',
    '--new-session',
    '--die-with-parent',
    '--clearenv',
    '--hostname',
    'review',
    ...runtimeLibraries(),
    '--ro-bind',
    '/bin/sh',
    '/sh',
    '--ro-bind',
    program,
    '/agy',
    '--ro-bind',
    '/etc/resolv.conf',
    '/etc/resolv.conf',
    '--ro-bind',
    '/etc/ssl/certs/ca-certificates.crt',
    '/etc/ssl/certs/ca-certificates.crt',
    '--dev',
    '/dev',
    '--tmpfs',
    '/tmp',
    '--dir',
    '/home/review/.gemini/antigravity-cli',
    '--ro-bind',
    definition,
    '/home/review/.gemini/config/agents/orca-review.md',
    '--dir',
    REVIEW_DIR,
    '--chdir',
    REVIEW_DIR,
    '--setenv',
    'HOME',
    '/home/review',
    '--setenv',
    'PATH',
    '/empty',
    '--setenv',
    'AGY_CLI_DISABLE_AUTO_UPDATE',
    'true',
    '--setenv',
    'AGY_CLI_FORCE_FILE_TOKEN_STORAGE',
    'true',
    '--setenv',
    'AGY_UNIFIED_LOGIN',
    'false',
    '--',
    '/sh',
    '-ceu',
    bootstrap,
    'review',
    '--agent',
    REVIEW_AGENT,
    '--model',
    model,
    ...(effort ? ['--effort', effort] : []),
    '--disable-slash-commands',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--settings',
    settings
  ]
}

export async function prepareAntigravityReview(launch: ReviewLaunch) {
  const { cwd, deps, signal, home, model, effort } = launch
  const userHome = dirname(home)
  const commandSettings = deps.resolveAgentCommandSettings?.()
  if (
    process.platform !== 'linux' ||
    !['x64', 'arm64'].includes(process.arch) ||
    !isAbsolute(home) ||
    home !== join(userHome, '.gemini') ||
    !savedChatAuthIsPersonal(commandSettings?.antigravityChatAuth)
  ) {
    throw new Error('Linux host Google login required.')
  }
  const env = await launch.environment.resolveAgentEnvironment('antigravity')
  const { command, prefixArgs } = await resolveAcpLaunchCommandAsync(ANTIGRAVITY_LAUNCH_SPEC, env, {
    dataDirectory: deps.stateDirectory,
    commandSettings
  })
  if (
    !isAbsolute(command) ||
    env.HOME !== userHome ||
    (env.GEMINI_HOME && env.GEMINI_HOME !== home) ||
    env.AGY_ACCOUNT ||
    env.GOOGLE_GEMINI_BASE_URL ||
    !(await agySignsInWithPersonalGoogle(userHome)) ||
    (await agyHomeMayUseFileGateway(userHome, env)) ||
    (await agyHomeCanAuthWithoutGoogleLogin(userHome, env))
  ) {
    throw new Error('Unsupported Antigravity launch.')
  }
  await assertHostCredentialAuthority(env, { command, prefixArgs, explicitCommand: true })
  signal.throwIfAborted()
  const selected = await prepareAntigravityAccountForLaunch({
    launchAgent: 'antigravity',
    env,
    envIsComplete: true,
    mayPrompt: false,
    skipNotePane: true,
    authorityVerified: true
  })
  const revision = AGY_HOST_SELECTION.choiceRevision
  signal.throwIfAborted()
  const definition = join(cwd, 'review.md')
  await writeFile(definition, agent, { flag: 'wx', mode: 0o600 })
  signal.throwIfAborted()
  const login = reviewAccessGrant(await createAntigravityHostCredentialBackend(userHome).read())
  const sameAccount = () =>
    selected != null &&
    (AGY_HOST_SELECTION.current() ?? '') === selected &&
    AGY_HOST_SELECTION.choiceRevision === revision
  if (!sameAccount()) {
    throw new Error('Antigravity account changed.')
  }
  const args = antigravitySandboxArgs(command, definition, model, effort)
  return { login, sameAccount, program: { command: '/usr/bin/bwrap', args, cwd } }
}

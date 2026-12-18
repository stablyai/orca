import { writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import { BLIND_REVIEW_INSTRUCTIONS } from '../../../../shared/rpc-contract/agent-blind-review-params'
import { resolveAcpLaunchCommandAsync } from '../../../acp/launch/acp-launch-command'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../antigravity/antigravity-acp-launch-spec'
import { assertHostCredentialAuthority } from '../../../antigravity/agy-launch-credential-authority'
import {
  agyHomeCanAuthWithoutGoogleLogin,
  agyHomeMayUseFileGateway
} from '../../../antigravity/agy-non-google-auth'
import { agySignsInWithPersonalGoogle } from '../../../antigravity/antigravity-host-acp'
import { savedChatAuthIsPersonal } from '../../../antigravity/antigravity-chat-auth-method'
import { captureHostReviewGrant } from './antigravity-review-grant'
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
  const definition = join(cwd, 'review.md')
  await writeFile(definition, agent, { flag: 'wx', mode: 0o600 })
  signal.throwIfAborted()
  const { login, checkAccount } = await captureHostReviewGrant(userHome, signal)
  const args = antigravitySandboxArgs(command, definition, model, effort)
  return { login, checkAccount, program: { command: '/usr/bin/bwrap', args, cwd } }
}

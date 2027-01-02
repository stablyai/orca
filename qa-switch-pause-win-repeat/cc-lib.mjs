import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
export const J = JSON.stringify
export const checkDir = import.meta.dirname
export const workspace = process.env.GITHUB_WORKSPACE || process.cwd()
export const runnerTemp = process.env.RUNNER_TEMP || path.dirname(checkDir)
export const realBin = path.join(runnerTemp, 'real-bin')
export const PS = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'
export const AGENTS =
  'gh glab acli agy aider amp ante auggie autohand claude cline cn codebuddy codebuff codex command-code copilot crush cursor-agent devin droid dsh dsh-tui freebuff gemini goose grok hermes jcode kilo kimi kiro-cli mcode mimo minimax-code muse omp openclaude openclaw opencode opencode2 pi prime-agent qodercli qoderclicn qwen reasonix rovodev traecli vibe zcode zcode-cli antigravity cursor'.split(
    ' '
  )

export const lines = (f) => {
  try {
    return fs
      .readFileSync(f, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((x) => {
        try {
          return JSON.parse(x)
        } catch {
          return {}
        }
      })
  } catch {
    return []
  }
}

const b64 = (o) => Buffer.from(J(o)).toString('base64url')
const now = () => Math.floor(Date.now() / 1000)

const jwt = (email, sub, acct, { omitEmail = false, workspaceOnly = false } = {}) => {
  const authClaim = workspaceOnly
    ? { workspace_account_id: acct, chatgpt_plan_type: 'plus', chatgpt_user_id: sub, user_id: sub }
    : { chatgpt_account_id: acct, workspace_account_id: acct, chatgpt_plan_type: 'plus', chatgpt_user_id: sub, user_id: sub }
  const payload = {
    ...(omitEmail ? {} : { email, email_verified: true }),
    sub,
    iat: now() - 60,
    exp: now() + 2592000,
    'https://api.openai.com/auth': authClaim,
    ...(omitEmail ? {} : { 'https://api.openai.com/profile': { email, email_verified: true } })
  }
  return `${b64({ alg: 'none', typ: 'JWT' })}.${b64(payload)}.qa`
}

export const codexAuth = (email, sub, acct, opts = {}) => {
  const t = jwt(email, sub, acct, opts)
  return J({
    auth_mode: 'chatgpt',
    OPENAI_API_KEY: null,
    tokens: {
      id_token: t,
      access_token: t,
      refresh_token: 'fake-refresh-' + acct,
      ...(opts.workspaceOnly ? {} : { account_id: acct })
    },
    last_refresh: new Date().toISOString()
  })
}

// real=true: real claude.exe and codex.exe live in realBin (firewall-blocked); all other 52 agents are stand-in stubs in h\bin.
// real=false: every agent (all 54) is a stand-in stub in h\bin (isolation preflight).
export function home({ name, mock, settings = {}, real = true, codexBAuthFault = false }) {
  const h = path.join(runnerTemp, 'h', name)
  if (fs.existsSync(h)) fs.rmSync(h, { recursive: true, force: true })
  const w = (f, s) => {
    const full = path.join(h, f)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, s)
  }
  for (const d of ['data', 'app', 'local', 'tmp', 'bin', '.claude', '.codex', 'cache', 'config', 'state', 'share', 'work', 'repo']) {
    fs.mkdirSync(path.join(h, d), { recursive: true })
  }
  w(
    'bin/stub.cjs',
    "const [,,n,...a]=process.argv;require('fs').appendFileSync(require('path').join(__dirname,'..','events'),JSON.stringify({at:Date.now(),standIn:n,args:a.slice(0,3)})+'\\n');process.exit(1)"
  )
  for (const a of AGENTS) {
    if (real && (a === 'codex' || a === 'claude')) continue
    w('bin/' + a + '.cmd', '@echo off\r\n"' + process.execPath + '" "%~dp0stub.cjs" ' + a + ' %*\r\n')
    w(
      'bin/' + a,
      '#!/bin/sh\nexec "' + process.execPath.replaceAll('\\', '/') + '" "$(cygpath -w "$(dirname "$0")")\\\\stub.cjs" ' + a + ' "$@"\n'
    )
  }
  w('.bash_profile', 'export PATH="$HOME/bin:' + (real ? realBin.replaceAll('\\', '/') + ':' : '') + '$PATH"\n')
  w('events', '')

  const repo = path.join(h, 'repo')
  w('repo/README.md', '# Demo\n')
  for (const a of [
    ['init', '-q', '-b', 'main'],
    ['config', 'user.name', 'Demo'],
    ['config', 'user.email', 'demo@example.test'],
    ['add', '.'],
    ['commit', '-q', '-m', 'init']
  ]) {
    execFileSync('git', a, {
      cwd: repo,
      windowsHide: true,
      env: { ...process.env, HOME: h, USERPROFILE: h, GIT_CONFIG_NOSYSTEM: '1' }
    })
  }

  const toml = `model = "gpt-5.4"\ncli_auth_credentials_store = "file"\nmodel_provider = "mock"\nchatgpt_base_url = "http://127.0.0.1:${mock}/backend-api"\napproval_policy = "never"\nsandbox_mode = "danger-full-access"\ncheck_for_update_on_startup = false\n\n[features]\napps = false\n\n[model_providers.mock]\nname = "Mock"\nbase_url = "http://127.0.0.1:${mock}/v1"\nenv_key = "MOCK_OPENAI_KEY"\nwire_api = "responses"\nsupports_websockets = false\nenv_http_headers = { "x-qa-codex-home" = "CODEX_HOME" }\n\n[projects.${J(repo)}]\ntrust_level = "trusted"\n\n[projects.${J(path.join(h, 'work'))}]\ntrust_level = "trusted"\n`
  w('.codex/config.toml', toml)
  const cs = J({ skipDangerousModePermissionPrompt: true })
  w('.claude/settings.json', cs)
  const proj = {
    hasCompletedOnboarding: true,
    bypassPermissionsModeAccepted: true,
    projects: {
      [repo]: { allowedTools: [], hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true },
      [path.join(h, 'work')]: { allowedTools: [], hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true }
    }
  }
  const cred = (t) =>
    J({
      claudeAiOauth: {
        accessToken: 'sk-ant-oat01-qa-fake-oauth-' + t,
        refreshToken: 'sk-ant-ort01-qa-fake-' + t,
        expiresAt: Date.now() + 2592e6,
        scopes: ['user:inference', 'user:profile', 'user:sessions:claude_code'],
        subscriptionType: 'max',
        rateLimitTier: 'default_claude_max_20x'
      }
    })
  const who = (t, email, org, disp = 'Demo') => ({
    accountUuid: `00000000-0000-4000-8000-${Buffer.from('qa-' + t).toString('hex').padStart(12, '0').slice(-12)}`,
    emailAddress: email,
    organizationUuid: `00000000-0000-4000-9000-${Buffer.from('qa-' + t).toString('hex').padStart(12, '0').slice(-12)}`,
    organizationName: org,
    organizationRole: 'admin',
    billingType: 'stripe_subscription',
    displayName: disp
  })
  const t = Date.now() - 120000
  w('.claude.json', J(proj))
  w('.claude/.claude.json', J(proj))

  const cxDefs = [
    { id: 'fake-acct-a', email: 'ada@example.test', displayName: 'Ada', sub: 'user_fake-acct-a', acct: 'acct_fake_a', label: 'Demo A' },
    { id: 'fake-acct-b', email: 'ben@example.test', displayName: 'Ben', sub: 'user_fake-acct-b', acct: 'acct_fake_b', label: 'Demo B' }
  ]
  const cx = cxDefs.map((d) => {
    const rel = `data/codex-accounts/${d.id}/home`
    const fault = codexBAuthFault && d.id === 'fake-acct-b'
    w(`${rel}/.orca-managed-home`, `${d.id}\n`)
    w(`${rel}/auth.json`, codexAuth(d.email, d.sub, d.acct, fault ? { omitEmail: true, workspaceOnly: true } : {}))
    w(`${rel}/config.toml`, toml)
    return {
      id: d.id,
      email: d.email,
      displayName: d.displayName,
      managedHomePath: path.join(h, 'data', 'codex-accounts', d.id, 'home'),
      managedHomeRuntime: 'host',
      providerAccountId: fault ? null : d.acct,
      workspaceAccountId: d.acct,
      workspaceLabel: d.label,
      chatgptUser: {
        id: d.sub,
        email: d.email,
        providerAccountId: fault ? null : d.acct,
        workspaceAccountId: d.acct,
        lastAuthenticatedAt: t
      },
      createdAt: t,
      updatedAt: t,
      lastAuthenticatedAt: t
    }
  })

  const clDefs = [
    { id: 'qa-claude-a', tag: 'a', email: 'ada@example.test', displayName: 'Ada', org: 'Demo' },
    { id: 'qa-claude-b', tag: 'b', email: 'bob.claude@example.test', displayName: 'Bob', org: 'Beta Studio' }
  ]
  const cl = clDefs.map((d) => {
    const p = `data/claude-profiles/${d.id}/home/`
    const info = who(d.tag, d.email, d.org, d.displayName)
    w(p + '.credentials.json', cred(d.tag))
    w(p + '.claude.json', J({ ...proj, oauthAccount: info }))
    w(p + 'settings.json', cs)
    return {
      id: d.id,
      email: d.email,
      displayName: d.displayName,
      managedAuthPath: '',
      managedAuthRuntime: 'host',
      authMethod: 'subscription-oauth',
      organizationUuid: info.organizationUuid,
      organizationName: d.org,
      createdAt: t,
      updatedAt: t,
      lastAuthenticatedAt: t
    }
  })

  const profile = JSON.parse(fs.readFileSync(path.join(checkDir, 'profile.json'), 'utf8'))
  profile.settings.telemetry = { ...(profile.settings.telemetry || {}), optedIn: false }
  profile.ui = { ...(profile.ui || {}), contextualToursAutoEligible: false }
  Object.assign(profile.settings, {
    workspaceDir: path.join(h, 'work'),
    terminalWindowsShell: 'git-bash',
    sidebarSectionsIntro: 'dismissed',
    unifiedSidebarIntro: 'dismissed',
    disabledTuiAgents: ['antigravity'],
    claudeOAuthUsageEnabled: true,
    automaticAccountSwitching: true,
    nativeChatAutoContinueAfterUsageLimit: true,
    nativeChatAutoContinueAfterUsageLimitDefaultedOn: true,
    nativeChatInheritShellEnvironment: false,
    agentDefaultSurface: 'chat',
    nativeChatProviders: { claude: true, codex: true, antigravity: false },
    nativeChatQueueFollowUps: true,
    botFollowUps: 'queue',
    botsEnabled: true,
    skipCodexRateLimitResetConfirm: true,
    codexManagedAccounts: cx,
    claudeManagedAccounts: cl,
    activeCodexManagedAccountId: 'fake-acct-a',
    activeClaudeManagedAccountId: 'qa-claude-a',
    activeCodexManagedAccountIdsByRuntime: { host: 'fake-acct-a', wsl: {} },
    activeClaudeManagedAccountIdsByRuntime: { host: 'qa-claude-a', wsl: {} },
    ...settings
  })
  w('data/orca-data.json', J(profile))
  w(
    'login.json',
    J({
      codex: { email: 'login@example.test', sub: 'user_cli', account: 'acct_cli_codex' },
      claude: {
        email: 'login@example.test',
        uuid: who('cli', 'login@example.test', 'Demo').accountUuid,
        org: who('cli', 'login@example.test', 'Demo').organizationUuid,
        orgName: 'Demo',
        tag: 'cli-login'
      }
    })
  )
  return h
}

export function fixCodexBAuth(h) {
  fs.writeFileSync(
    path.join(h, 'data', 'codex-accounts', 'fake-acct-b', 'home', 'auth.json'),
    codexAuth('ben@example.test', 'user_fake-acct-b', 'acct_fake_b', { omitEmail: false, workspaceOnly: true })
  )
}

export const envFor = (h, sink, { real = true } = {}) => {
  const crt = path.join(h, 'tmp', 'usage-proxy.crt')
  const P = 'http://127.0.0.1:' + sink
  const pathList = [
    path.join(h, 'bin'),
    ...(real ? [realBin] : []),
    path.dirname(process.execPath),
    'C:\\Program Files\\nodejs',
    'C:\\Program Files\\Git\\cmd',
    'C:\\Program Files\\Git\\bin',
    'C:\\Windows\\System32',
    'C:\\Windows',
    'C:\\Windows\\System32\\WindowsPowerShell\\v1.0',
    'C:\\Program Files\\PowerShell\\7'
  ].join(';')
  return {
    SystemRoot: 'C:\\Windows',
    SystemDrive: 'C:',
    windir: 'C:\\Windows',
    ComSpec: 'C:\\Windows\\System32\\cmd.exe',
    PATHEXT: '.COM;.EXE;.BAT;.CMD',
    OS: 'Windows_NT',
    NUMBER_OF_PROCESSORS: process.env.NUMBER_OF_PROCESSORS || '4',
    PROCESSOR_ARCHITECTURE: 'AMD64',
    ProgramData: 'C:\\ProgramData',
    ProgramFiles: 'C:\\Program Files',
    'ProgramFiles(x86)': 'C:\\Program Files (x86)',
    USERNAME: 'demo',
    COMPUTERNAME: 'DEMO',
    HOME: h,
    USERPROFILE: h,
    HOMEDRIVE: path.parse(h).root.slice(0, 2),
    HOMEPATH: h.slice(2),
    APPDATA: path.join(h, 'app'),
    LOCALAPPDATA: path.join(h, 'local'),
    TEMP: path.join(h, 'tmp'),
    TMP: path.join(h, 'tmp'),
    CLAUDE_CONFIG_DIR: path.join(h, '.claude'),
    CODEX_HOME: path.join(h, '.codex'),
    XDG_CONFIG_HOME: path.join(h, 'config'),
    XDG_CACHE_HOME: path.join(h, 'cache'),
    XDG_DATA_HOME: path.join(h, 'share'),
    XDG_STATE_HOME: path.join(h, 'state'),
    NODE_ENV: 'development',
    DO_NOT_TRACK: '1',
    MOCK_OPENAI_KEY: 'fake',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    DISABLE_AUTOUPDATER: '1',
    HTTP_PROXY: P,
    HTTPS_PROXY: P,
    NO_PROXY: '127.0.0.1,localhost',
    NODE_TLS_REJECT_UNAUTHORIZED: '0',
    NODE_EXTRA_CA_CERTS: crt,
    SSL_CERT_FILE: crt,
    CODEX_CA_CERTIFICATE: crt,
    GIT_CONFIG_NOSYSTEM: '1',
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE: '1',
    ORCA_BACKGROUND_LAUNCH: '1',
    ORCA_E2E_HEADLESS: '1',
    ORCA_TELEMETRY_DISABLED: '1',
    ORCA_DEV_USER_DATA_PATH: path.join(h, 'data'),
    ORCA_E2E_USER_DATA_DIR: path.join(h, 'data'),
    ORCA_E2E_HOME_DIR: h,
    ORCA_DISABLE_MACOS_LOGIN_SHELL: '1',
    ORCA_E2E_QA_HOME: h,
    ORCA_E2E_QA_TOP: runnerTemp + '\\',
    ORCA_E2E_QA_BIN: path.join(h, 'bin'),
    PSModuleAnalysisCachePath: path.join(h, 'cache', 'ps-modules'),
    Path: pathList
  }
}

export const electronExe = path.join(workspace, 'node_modules', 'electron', 'dist', 'electron.exe')

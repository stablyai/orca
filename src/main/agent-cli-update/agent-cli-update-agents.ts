// How each agent's own CLI reports its version, where its releases are published, and how it updates.

import { isAbsolute, join } from 'node:path'
import type { AgentCliUpdateAgent } from '../../shared/agent-launch/installation/agent-cli-update'
import { isPathInsideOrEqual } from '../../shared/file-access/cross-platform-path'
import {
  compareAppVersions,
  parseCliVersion
} from '../../shared/app-lifecycle/identity/app-version'
import { parseCodexCliVersion } from '../../shared/agent-launch/startup/codex-cli-installation'
import { isCodexDesktopAppBinaryPath } from '../../shared/shell/command-resolution/codex-app-launcher'
import { agentSessionInstallCommand } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { isUnifiedCursorVersion } from '../acp/launch/acp-minimum-versions'
import type { AgentCliReleaseSource } from './agent-cli-latest-release'
import { SILENT_DOWNLOAD_UPDATER_MAX_MS, UPDATER_MAX_MS } from './agent-cli-updater-process'

/** Runs `args` on the found CLI (or on `program`, the package manager that owns it), or names a command the user runs themselves; a bare http(s) URL as `command` names a page to open. */
export type AgentCliUpdatePlan =
  | { runnable: true; program?: string; args: readonly string[] }
  | { runnable: false; command: string }

type AgentCliUpdateDefinition = {
  parseVersion?: typeof parseCliVersion
  /** Its launcher runs a newer copy from elsewhere, so an unchanged file doesn't mean an unchanged version. */
  updatesOutsideLauncher?: true
  /** Its own updater downloads without printing progress, so going quiet doesn't mean it waits on a prompt. */
  silentDownload?: true
  latest: (
    installed: string,
    realPath: string,
    env?: Readonly<Record<string, string>>
  ) => AgentCliReleaseSource
  plan: (
    installed: string,
    realPath: string,
    env?: Readonly<Record<string, string>>
  ) => AgentCliUpdatePlan
}

const npm = (pkg: string): AgentCliReleaseSource => ({ kind: 'npm', package: pkg })
const selfUpdate = (...args: string[]): (() => AgentCliUpdatePlan) => {
  const plan: AgentCliUpdatePlan = { runnable: true, args }
  return () => plan
}

// `codex update` arrived in 0.126.0; older builds are updated by hand.
const CODEX_UPDATE_COMMAND_SINCE = '0.126.0'
// Earlier releases read `qwen update` as a prompt and run it.
const QWEN_UPDATE_COMMAND_SINCE = '0.20.0'
// Below 2.0.0 is the archived Python CLI, which Kimi Code replaces rather than updates.
const KIMI_CODE_SINCE = '2.0.0'

function homebrewOwner(realPath: string): { keg: string; cask: boolean } | null {
  const owner = /\/(Caskroom|Cellar)\/([^/]+)\//.exec(realPath.replaceAll('\\', '/'))
  return owner ? { keg: owner[2], cask: owner[1] === 'Caskroom' } : null
}

// Only the agent's own keg counts: a mise or Volta shim on PATH resolves into that manager's keg.
function homebrewUpgradeCommand(keg: string, realPath: string): string | null {
  const owner = homebrewOwner(realPath)
  return owner?.keg === keg ? `brew upgrade ${owner.cask ? '--cask ' : ''}${keg}` : null
}

// `claude-code` follows Claude's stable channel and `claude-code@latest` its latest one.
const CLAUDE_CASKS = new Set(['claude-code', 'claude-code@latest'])

export function claudeHomebrewCask(realPath: string): string | null {
  const owner = homebrewOwner(realPath)
  return owner?.cask && CLAUDE_CASKS.has(owner.keg) ? owner.keg : null
}

// The CLI's own update only prints the package manager's command for an install it owns.
const packageManagerPlan = (command: string | null): AgentCliUpdatePlan | null =>
  command ? { runnable: false, command } : null

// `claude update` only names the brew or winget command for these installs.
function claudeUpdatePlan(_installed: string, realPath: string): AgentCliUpdatePlan {
  const cask = claudeHomebrewCask(realPath)
  const command = /Microsoft[/\\]WinGet[/\\]Packages[/\\]Anthropic\.ClaudeCode_/i.test(realPath)
    ? 'winget upgrade Anthropic.ClaudeCode'
    : cask && `brew upgrade --cask ${cask}`
  return packageManagerPlan(command) ?? { runnable: true, args: ['update'] }
}

function manualCodexUpdateCommand(realPath: string): string {
  const path = realPath.replaceAll('\\', '/')
  if (path.includes('/node_modules/@openai/codex/')) {
    return 'npm install -g @openai/codex@latest'
  }
  return (
    homebrewUpgradeCommand('codex', path) ??
    agentSessionInstallCommand('codex', process.platform) ??
    'codex update'
  )
}

// Volta runs the copy it installed: its Windows shims are .cmd scripts in its bin folder, its other
// shims link to volta-shim. The CLI's own update changes npm's copy instead, or refuses.
function voltaInstallCommand(pkg: string, realPath: string): string | null {
  return /[/\\]volta[/\\]bin[/\\][^/\\]+\.cmd$|(?:^|[/\\])volta-shim(?:\.exe)?$/i.test(realPath)
    ? `volta install ${pkg}@latest`
    : null
}

// `opencode upgrade` stays on the installed major: 1.x ships as opencode-ai, 2.x as @opencode/cli.
const opencodePackage = (installed: string): string =>
  compareAppVersions(installed, '2.0.0') >= 0 ? '@opencode/cli' : 'opencode-ai'

function isNpmInstall(realPath: string): boolean {
  return /[/\\]node_modules[/\\]/.test(realPath)
}

function isUnifiedGrokBinary(realPath: string): boolean {
  return /(?:^|[/\\])agent-host(?:-[^/\\]+)?(?:\.exe)?$/i.test(realPath)
}

function isUvToolInstall(
  pkg: string,
  realPath: string,
  env?: Readonly<Record<string, string>>
): boolean {
  if (realPath.replaceAll('\\', '/').includes(`/uv/tools/${pkg}/`)) {
    return true
  }
  const toolDir = env?.UV_TOOL_DIR?.trim()
  return Boolean(
    toolDir && isAbsolute(toolDir) && isPathInsideOrEqual(join(toolDir, pkg), realPath)
  )
}

// `vibe update` asks before installing and needs a terminal, so Orca runs the uv command it would.
// On Windows a running Vibe locks the files uv replaces.
function vibeUpdatePlan(
  _installed: string,
  realPath: string,
  env?: Readonly<Record<string, string>>
): AgentCliUpdatePlan {
  return process.platform !== 'win32' && isUvToolInstall('mistral-vibe', realPath, env)
    ? { runnable: true, program: 'uv', args: ['tool', 'upgrade', 'mistral-vibe'] }
    : { runnable: false, command: 'vibe update' }
}

// Other self-updates follow how the CLI was installed (native, npm, bun, Homebrew), and a
// package manager behind the release is caught by the version read after it.
const AGENT_CLI_UPDATE_DEFINITIONS: Record<AgentCliUpdateAgent, AgentCliUpdateDefinition> = {
  claude: {
    // Over an npm install `claude update` installs npm's tag for the channel, which can lag Claude's own release.
    latest: (_installed, realPath) => {
      const cask = claudeHomebrewCask(realPath)
      if (cask) {
        return { kind: 'homebrew-cask', cask }
      }
      return isNpmInstall(realPath) ? { kind: 'claude-npm' } : { kind: 'claude' }
    },
    plan: claudeUpdatePlan
  },
  codex: {
    parseVersion: parseCodexCliVersion,
    silentDownload: true,
    // `codex update` on a cask install runs `brew upgrade --cask codex`, whose cask trails the
    // release its npm and standalone builds publish from.
    latest: (_installed, realPath) => {
      const owner = homebrewOwner(realPath)
      return owner?.cask && owner.keg === 'codex'
        ? { kind: 'homebrew-cask', cask: 'codex' }
        : { kind: 'github', repo: 'openai/codex', tagPrefix: 'rust-v' }
    },
    plan: (installed, realPath) =>
      isCodexDesktopAppBinaryPath(realPath)
        ? { runnable: false, command: 'https://chatgpt.com/codex' }
        : (packageManagerPlan(voltaInstallCommand('@openai/codex', realPath)) ??
          (compareAppVersions(installed, CODEX_UPDATE_COMMAND_SINCE) >= 0
            ? { runnable: true, args: ['update'] }
            : { runnable: false, command: manualCodexUpdateCommand(realPath) }))
  },
  // Stock `grok update` follows npm's latest tag; unified agent-host installs (and Windows copies
  // whose config selects a unified channel) follow the unified feed.
  grok: {
    latest: (installed, realPath, env) =>
      isUnifiedGrokBinary(realPath)
        ? { kind: 'grok-unified', env }
        : !isNpmInstall(realPath) && isUnifiedCursorVersion(installed)
          ? { kind: 'grok-unified', env, fallbackNpm: '@xai-official/grok' }
          : npm('@xai-official/grok'),
    plan: selfUpdate('update')
  },
  opencode: {
    latest: (installed) => npm(opencodePackage(installed)),
    plan: (installed, realPath) =>
      packageManagerPlan(voltaInstallCommand(opencodePackage(installed), realPath)) ?? {
        runnable: true,
        args: ['upgrade']
      }
  },
  opencode2: {
    latest: () => npm('@opencode/cli'),
    plan: (_installed, realPath) =>
      packageManagerPlan(voltaInstallCommand('@opencode/cli', realPath)) ?? {
        runnable: true,
        args: ['upgrade']
      }
  },
  omp: { latest: () => npm('@oh-my-pi/pi-coding-agent'), plan: selfUpdate('update') },
  // An npm install's loader runs the newest copy in Copilot's package cache.
  copilot: {
    updatesOutsideLauncher: true,
    latest: () => npm('@github/copilot'),
    plan: selfUpdate('update')
  },
  kimi: {
    latest: () => npm('@moonshot-ai/kimi-code'),
    plan: (installed, realPath) =>
      packageManagerPlan(homebrewUpgradeCommand('kimi-code', realPath)) ??
      (compareAppVersions(installed, KIMI_CODE_SINCE) >= 0
        ? { runnable: true, args: ['update', '--yes'] }
        : {
            runnable: false,
            command:
              agentSessionInstallCommand('kimi', process.platform) ??
              'https://moonshotai.github.io/kimi-code/'
          })
  },
  cursor: {
    // Calendar builds append a commit hash that parses as a prerelease; unified builds use real semver.
    parseVersion: (output) => {
      const version = parseCliVersion(output)
      return version && !isUnifiedCursorVersion(version) ? version.split('-')[0] : version
    },
    latest: (installed, realPath, env) =>
      isUnifiedCursorVersion(installed) || isUnifiedGrokBinary(realPath)
        ? { kind: 'grok-unified', env }
        : { kind: 'acp-registry', id: 'cursor' },
    plan: selfUpdate('update')
  },
  // `hermes update` restarts the profile's gateways, which serve its open chats, so the user runs it.
  // It updates the checkout the launcher execs and leaves the launcher itself untouched.
  hermes: {
    updatesOutsideLauncher: true,
    latest: () => ({ kind: 'github', repo: 'NousResearch/hermes-agent', tagPrefix: 'v' }),
    // Hermes dropped Homebrew and its formula no longer updates, so a keg moves to Hermes' installer.
    plan: (_installed, realPath) => ({
      runnable: false,
      command:
        homebrewOwner(realPath)?.keg === 'hermes-agent'
          ? (agentSessionInstallCommand('hermes', process.platform) ??
            'https://hermes-agent.nousresearch.com/docs/getting-started/installation')
          : 'hermes update'
    })
  },
  // `goose update` replaces its own binary with the stable release's.
  goose: {
    latest: () => ({ kind: 'github', repo: 'aaif-goose/goose', tagPrefix: 'v' }),
    plan: selfUpdate('update')
  },
  // `auggie upgrade` installs its prerelease channel, so the user installs npm's stable release.
  aug: {
    latest: () => npm('@augmentcode/auggie'),
    plan: () => ({ runnable: false, command: 'npm install -g @augmentcode/auggie@latest' })
  },
  // `kilo` upgrades the way it was installed, as OpenCode 1.x does.
  kilo: { latest: () => npm('@kilocode/cli'), plan: selfUpdate('upgrade') },
  // `mimo upgrade` doesn't recognize a Homebrew install and waits on an "Install anyways?" prompt
  // without a terminal.
  'mimo-code': {
    latest: () => npm('@mimo-ai/cli'),
    plan: (_installed, realPath) =>
      packageManagerPlan(homebrewUpgradeCommand('mimo-code', realPath)) ?? {
        runnable: true,
        args: ['upgrade']
      }
  },
  // On an npm build `qwen update` prints the command to run, which the failed update shows.
  // The standalone launcher runs the newest copy in its own folder.
  'qwen-code': {
    updatesOutsideLauncher: true,
    latest: () => npm('@qwen-code/qwen-code'),
    plan: (installed, realPath) =>
      packageManagerPlan(homebrewUpgradeCommand('qwen-code', realPath)) ??
      (compareAppVersions(installed, QWEN_UPDATE_COMMAND_SINCE) >= 0
        ? { runnable: true, args: ['update'] }
        : {
            runnable: false,
            command:
              agentSessionInstallCommand('qwen-code', process.platform) ??
              'npm install -g @qwen-code/qwen-code@latest'
          })
  },
  // `devin update` needs a terminal: without one it exits 130 before checking.
  devin: {
    latest: () => ({ kind: 'acp-registry', id: 'devin' }),
    plan: () => ({ runnable: false, command: 'devin update' })
  },
  // `codebuddy update` follows how it was installed (npm, Homebrew or its native installer).
  codebuddy: { latest: () => npm('@tencent-ai/codebuddy-code'), plan: selfUpdate('update') },
  // `agy update` installs the build Google's manifest names, as its own background updater does.
  antigravity: {
    silentDownload: true,
    latest: () => ({ kind: 'agy' }),
    plan: selfUpdate('update')
  },
  // Vibe publishes releases on GitHub (tags vX.Y.Z), not npm.
  'mistral-vibe': {
    silentDownload: true,
    latest: () => ({ kind: 'github', repo: 'mistralai/mistral-vibe', tagPrefix: 'v' }),
    plan: vibeUpdatePlan
  },
  // Official `dsh` ships via npm or bundled inside the DeepSeek Harness Desktop app.
  dsh: {
    latest: () => npm('@deepseek-ai/dsh'),
    plan: (_installed, realPath) => {
      const normalized = realPath.replaceAll('\\', '/')
      const brew = homebrewUpgradeCommand('deepseek-harness', normalized)
      if (brew) {
        return { runnable: false, command: brew }
      }
      if (/\/DeepSeek Harness(?:\.app\/Contents)?\/Resources\/runtime\/cli\//i.test(normalized)) {
        return { runnable: false, command: 'https://deepseek-harness.github.io/deepseek-harness/' }
      }
      return { runnable: false, command: 'npm install -g @deepseek-ai/dsh@latest' }
    }
  }
}

export function agentCliUpdateDefinition(agent: AgentCliUpdateAgent): AgentCliUpdateDefinition {
  return AGENT_CLI_UPDATE_DEFINITIONS[agent]
}

export function agentCliUpdaterLimits(
  agent: AgentCliUpdateAgent,
  realPath: string
): { idleStop: boolean; timeoutMs: number } {
  const { silentDownload } = AGENT_CLI_UPDATE_DEFINITIONS[agent]
  // npm prints nothing while it downloads, and its install can outlast the idle stop; killing it
  // mid-install leaves the CLI it replaced without the binary it needs.
  return {
    idleStop: !silentDownload && !isNpmInstall(realPath),
    timeoutMs: silentDownload ? SILENT_DOWNLOAD_UPDATER_MAX_MS : UPDATER_MAX_MS
  }
}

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
import {
  deliveringKeg,
  homebrewOwner,
  homebrewReleaseSource,
  homebrewUpgradeCommand,
  type HomebrewDelivery
} from './agent-cli-homebrew-install'
import type { AgentCliReleaseSource } from './agent-cli-latest-release'

/** Runs `args` on the found CLI (or on `program`, the package manager that owns it), or names a command the user runs themselves; a bare http(s) URL as `command` names a page to open. */
export type AgentCliUpdatePlan =
  | { runnable: true; program?: string; args: readonly string[] }
  | { runnable: false; command: string; message?: string }

type AgentCliUpdateDefinition = {
  parseVersion?: typeof parseCliVersion
  /** Its launcher runs a newer copy from elsewhere, so an unchanged file doesn't mean an unchanged version. */
  updatesOutsideLauncher?: true
  /** It runs the newest copy its updater writes to a user-owned cache, so a read-only install doesn't block it. */
  updatesPackageCache?: true
  /** Its majors are separate products, so one isn't replaced by another unasked. */
  staysOnMajor?: true
  /** Its installer replaces an older product, which a package manager goes on offering. */
  installerReplacesOlder?: true
  latest: (
    installed: string,
    realPath: string,
    /** The CLI as found: the command its update runs and the environment it runs in. */
    cli?: { program: string; env: Readonly<Record<string, string>> }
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

// One declaration picks a keg's release feed and its plan, so `brew upgrade` is never paired with another feed.
function viaHomebrew(
  delivery: HomebrewDelivery,
  definition: AgentCliUpdateDefinition
): AgentCliUpdateDefinition {
  return {
    ...definition,
    latest: (installed, realPath, cli) => {
      const keg = deliveringKeg(delivery, installed, realPath)
      return keg ? homebrewReleaseSource(keg) : definition.latest(installed, realPath, cli)
    },
    plan: (installed, realPath) => {
      const keg = deliveringKeg(delivery, installed, realPath)
      return keg && !delivery.ownUpdateRunsBrew?.(realPath)
        ? { runnable: false, command: homebrewUpgradeCommand(keg) }
        : definition.plan(installed, realPath)
    }
  }
}

// `claude-code` follows Claude's stable channel and `claude-code@latest` its latest one.
const CLAUDE_HOMEBREW: HomebrewDelivery = { casks: ['claude-code', 'claude-code@latest'] }

export function claudeHomebrewCask(realPath: string): string | null {
  return deliveringKeg(CLAUDE_HOMEBREW, '', realPath)?.keg ?? null
}

// An agent's own update only names WinGet's command for an install WinGet owns, or fails on it.
function winGetUpgradePlan(realPath: string, packageId: string): AgentCliUpdatePlan | null {
  const path = realPath.replaceAll('\\', '/').toLowerCase()
  return path.includes(`/winget/packages/${packageId.toLowerCase()}_`)
    ? { runnable: false, command: `winget upgrade --id ${packageId} -e` }
    : null
}

// `codex update` runs brew only on macOS under Homebrew's standard prefixes; elsewhere it can't detect the install.
const CODEX_HOMEBREW: HomebrewDelivery = {
  casks: ['codex'],
  ownUpdateRunsBrew: (realPath) =>
    process.platform === 'darwin' && /^\/(?:opt\/homebrew|usr\/local)\//.test(realPath)
}

// Codex's npm and standalone builds publish from this release.
const CODEX_RELEASE: AgentCliReleaseSource = {
  kind: 'github',
  repo: 'openai/codex',
  tagPrefix: 'rust-v'
}

function manualCodexUpdateCommand(realPath: string): string {
  const path = realPath.replaceAll('\\', '/')
  if (path.includes('/node_modules/@openai/codex/')) {
    return 'npm install -g @openai/codex@latest'
  }
  // Codex's cask, or the formula it shipped as before.
  const owner = homebrewOwner(path)
  return owner?.keg === 'codex'
    ? homebrewUpgradeCommand(owner)
    : (agentSessionInstallCommand('codex', process.platform) ?? 'codex update')
}

// `opencode upgrade` stays on the installed major: 1.x ships as opencode-ai, 2.x as @opencode/cli.
const opencodePackage = (installed: string): string =>
  compareAppVersions(installed, '2.0.0') >= 0 ? '@opencode/cli' : 'opencode-ai'

export function isNpmInstall(realPath: string): boolean {
  return /[/\\]node_modules[/\\]/.test(realPath)
}

const DSH_NPM = npm('@deepseek-ai/dsh')

function isDshDesktopAppBinaryPath(realPath: string): boolean {
  return /\/DeepSeek Harness(?:\.app\/Contents)?\/Resources\/runtime\/cli\//i.test(
    realPath.replaceAll('\\', '/')
  )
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
  claude: viaHomebrew(CLAUDE_HOMEBREW, {
    // Over an npm install `claude update` installs npm's tag for the channel, which can lag Claude's own release.
    latest: (_installed, realPath) =>
      isNpmInstall(realPath) ? { kind: 'claude-npm' } : { kind: 'claude' },
    plan: (_installed, realPath) =>
      winGetUpgradePlan(realPath, 'Anthropic.ClaudeCode') ?? { runnable: true, args: ['update'] }
  }),
  codex: viaHomebrew(CODEX_HOMEBREW, {
    parseVersion: parseCodexCliVersion,
    latest: (installed, realPath) =>
      isCodexDesktopAppBinaryPath(realPath)
        ? { kind: 'bundled', installed, release: CODEX_RELEASE }
        : CODEX_RELEASE,
    plan: (installed, realPath) => {
      if (isCodexDesktopAppBinaryPath(realPath)) {
        return { runnable: false, command: 'https://chatgpt.com/codex' }
      }
      return (
        winGetUpgradePlan(realPath, 'OpenAI.Codex') ??
        (compareAppVersions(installed, CODEX_UPDATE_COMMAND_SINCE) >= 0
          ? { runnable: true, args: ['update'] }
          : { runnable: false, command: manualCodexUpdateCommand(realPath) })
      )
    }
  }),
  // Grok's own check names the release `grok update` installs: it depends on the installer, channel,
  // mirror and version pins. Homebrew's cask can trail it; so can WinGet's package, which has no feed here.
  grok: viaHomebrew(
    { casks: ['grok-build'] },
    {
      latest: (installed, realPath, cli) => ({
        kind: 'grok-update-check',
        program: cli?.program ?? realPath,
        installed,
        env: cli?.env
      }),
      plan: (_installed, realPath) =>
        winGetUpgradePlan(realPath, 'xAI.GrokBuild') ?? { runnable: true, args: ['update'] }
    }
  ),
  // `opencode upgrade` runs brew for Homebrew Core's formula (OpenCode 2); a 1.x keg of that name is the tap's and follows npm.
  opencode: viaHomebrew(
    { formulae: ['opencode'], since: '2.0.0', ownUpdateRunsBrew: () => true },
    {
      staysOnMajor: true,
      latest: (installed) => npm(opencodePackage(installed)),
      plan: selfUpdate('upgrade')
    }
  ),
  opencode2: {
    latest: () => npm('@opencode/cli'),
    plan: selfUpdate('upgrade')
  },
  omp: { latest: () => npm('@oh-my-pi/pi-coding-agent'), plan: selfUpdate('update') },
  // An npm install's loader runs the newest copy in Copilot's package cache.
  copilot: {
    updatesOutsideLauncher: true,
    updatesPackageCache: true,
    latest: () => npm('@github/copilot'),
    plan: selfUpdate('update')
  },
  kimi: viaHomebrew(
    { formulae: ['kimi-code'] },
    {
      installerReplacesOlder: true,
      latest: () => npm('@moonshot-ai/kimi-code'),
      plan: (installed) =>
        compareAppVersions(installed, KIMI_CODE_SINCE) >= 0
          ? { runnable: true, args: ['update', '--yes'] }
          : {
              runnable: false,
              command:
                agentSessionInstallCommand('kimi', process.platform) ??
                'https://moonshotai.github.io/kimi-code/'
            }
    }
  ),
  cursor: {
    // Calendar builds append a commit hash that parses as a prerelease; unified builds use real semver.
    parseVersion: (output) => {
      const version = parseCliVersion(output)
      return version && !isUnifiedCursorVersion(version) ? version.split('-')[0] : version
    },
    latest: (installed, realPath, cli) =>
      isUnifiedCursorVersion(installed) || isUnifiedGrokBinary(realPath)
        ? { kind: 'grok-unified', env: cli?.env }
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
  'mimo-code': viaHomebrew(
    { formulae: ['mimo-code'] },
    { latest: () => npm('@mimo-ai/cli'), plan: selfUpdate('upgrade') }
  ),
  // On an npm build `qwen update` prints the command to run, which the failed update shows.
  // The standalone launcher runs the newest copy in its own folder.
  'qwen-code': viaHomebrew(
    { formulae: ['qwen-code'] },
    {
      updatesOutsideLauncher: true,
      latest: () => npm('@qwen-code/qwen-code'),
      plan: (installed) =>
        compareAppVersions(installed, QWEN_UPDATE_COMMAND_SINCE) >= 0
          ? { runnable: true, args: ['update'] }
          : {
              runnable: false,
              command:
                agentSessionInstallCommand('qwen-code', process.platform) ??
                'npm install -g @qwen-code/qwen-code@latest'
            }
    }
  ),
  // `devin update` needs a terminal: without one it exits 130 before checking.
  devin: viaHomebrew(
    { casks: ['devin-cli'] },
    {
      latest: () => ({ kind: 'acp-registry', id: 'devin' }),
      plan: () => ({ runnable: false, command: 'devin update' })
    }
  ),
  // `codebuddy update` follows how it was installed (npm, Homebrew or its native installer).
  codebuddy: { latest: () => npm('@tencent-ai/codebuddy-code'), plan: selfUpdate('update') },
  // `agy update` installs the build Google's manifest names, as its own background updater does.
  antigravity: {
    latest: () => ({ kind: 'agy' }),
    plan: selfUpdate('update')
  },
  // Vibe publishes releases on GitHub (tags vX.Y.Z), not npm.
  'mistral-vibe': {
    latest: () => ({ kind: 'github', repo: 'mistralai/mistral-vibe', tagPrefix: 'v' }),
    plan: vibeUpdatePlan
  },
  // Official `dsh` ships via npm or bundled inside the DeepSeek Harness Desktop app.
  dsh: {
    latest: (installed, realPath) =>
      isDshDesktopAppBinaryPath(realPath)
        ? { kind: 'bundled', installed, release: DSH_NPM }
        : DSH_NPM,
    plan: (_installed, realPath) => {
      const normalized = realPath.replaceAll('\\', '/')
      const owner = homebrewOwner(normalized)
      if (owner?.keg === 'deepseek-harness') {
        return { runnable: false, command: homebrewUpgradeCommand(owner) }
      }
      if (isDshDesktopAppBinaryPath(normalized)) {
        return { runnable: false, command: 'https://deepseek-harness.github.io/deepseek-harness/' }
      }
      return { runnable: false, command: 'npm install -g @deepseek-ai/dsh@latest' }
    }
  }
}

export function agentCliUpdateDefinition(agent: AgentCliUpdateAgent): AgentCliUpdateDefinition {
  return AGENT_CLI_UPDATE_DEFINITIONS[agent]
}

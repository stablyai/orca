// How each agent's own CLI reports its version, where its releases are published, and how it updates.

import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { AgentCliUpdateAgent } from '../../shared/agent-launch/installation/agent-cli-update'
import {
  compareAppVersions,
  parseCliVersion
} from '../../shared/app-lifecycle/identity/app-version'
import { parseCodexCliVersion } from '../../shared/agent-launch/startup/codex-cli-installation'
import { agentSessionInstallCommand } from '../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import type { AgentCliReleaseSource } from './agent-cli-latest-release'

/** Runs `args` on the found CLI, or names a command the user runs themselves. */
export type AgentCliUpdatePlan =
  | { runnable: true; args: readonly string[] }
  | { runnable: false; command: string }

type AgentCliUpdateDefinition = {
  parseVersion?: typeof parseCliVersion
  /** Its launcher runs a newer copy from elsewhere, so an unchanged file doesn't mean an unchanged version. */
  updatesOutsideLauncher?: true
  latest: (
    installed: string,
    realPath: string
  ) => AgentCliReleaseSource | Promise<AgentCliReleaseSource>
  plan: (installed: string, realPath: string) => AgentCliUpdatePlan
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

// Only the agent's own keg counts: a mise or Volta shim on PATH resolves into that manager's keg.
function homebrewUpgradeCommand(keg: string, realPath: string): string | null {
  const owner = /\/(Caskroom|Cellar)\/([^/]+)\//.exec(realPath.replaceAll('\\', '/'))
  return owner?.[2] === keg
    ? `brew upgrade ${owner[1] === 'Caskroom' ? '--cask ' : ''}${keg}`
    : null
}

// The CLI's own update only prints the package manager's command for an install it owns.
const packageManagerPlan = (command: string | null): AgentCliUpdatePlan | null =>
  command ? { runnable: false, command } : null

function claudeUpdatePlan(_installed: string, realPath: string): AgentCliUpdatePlan {
  const command = /Microsoft[/\\]WinGet[/\\]Packages[/\\]Anthropic\.ClaudeCode_/i.test(realPath)
    ? 'winget upgrade Anthropic.ClaudeCode'
    : (homebrewUpgradeCommand('claude-code@latest', realPath) ??
      homebrewUpgradeCommand('claude-code', realPath))
  return packageManagerPlan(command) ?? { runnable: true, args: ['update'] }
}

async function openCodeRelease(
  installed: string,
  realPath: string
): Promise<AgentCliReleaseSource> {
  const keg = /^(.*\/Cellar\/opencode\/[^/]+)\//.exec(realPath)?.[1]
  if (keg) {
    const tap = await readFile(resolve(keg, 'INSTALL_RECEIPT.json'), 'utf8')
      .then((receipt) => JSON.parse(receipt)?.source?.tap)
      .catch(() => undefined)
    if (tap === 'homebrew/core') {
      return { kind: 'brew', keg: 'opencode', cask: false }
    }
  }
  return npm(compareAppVersions(installed, '2.0.0') >= 0 ? '@opencode/cli' : 'opencode-ai')
}

function copilotBrewCask(path: string): string | null {
  return /\/Caskroom\/(copilot-cli(?:@prerelease)?)\//.exec(path)?.[1] ?? null
}

function copilotUpdatePlan(_installed: string, realPath: string): AgentCliUpdatePlan {
  const path = realPath.replaceAll('\\', '/')
  const cask = copilotBrewCask(path)
  const command = cask
    ? homebrewUpgradeCommand(cask, path)
    : /Microsoft\/WinGet\/Packages\/GitHub\.Copilot_/i.test(path)
      ? 'winget upgrade GitHub.Copilot'
      : /\/gh\/copilot\/copilot(?:\.exe)?$/i.test(path)
        ? 'gh copilot update'
        : null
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

// Other self-updates follow how the CLI was installed (native, npm, bun, Homebrew), and a
// package manager behind the release is caught by the version read after it.
const AGENT_CLI_UPDATE_DEFINITIONS: Record<AgentCliUpdateAgent, AgentCliUpdateDefinition> = {
  claude: {
    latest: (_, path) => ({
      kind: 'claude',
      ...(homebrewUpgradeCommand('claude-code', path)
        ? { channel: 'stable' }
        : homebrewUpgradeCommand('claude-code@latest', path)
          ? { channel: 'latest' }
          : {})
    }),
    plan: claudeUpdatePlan
  },
  codex: {
    parseVersion: parseCodexCliVersion,
    // Codex's npm, Homebrew and standalone builds all publish from this release.
    latest: () => ({ kind: 'github', repo: 'openai/codex', tagPrefix: 'rust-v' }),
    plan: (installed, realPath) =>
      compareAppVersions(installed, CODEX_UPDATE_COMMAND_SINCE) >= 0
        ? { runnable: true, args: ['update'] }
        : { runnable: false, command: manualCodexUpdateCommand(realPath) }
  },
  // `grok update` follows the stable channel, which npm's latest tag carries.
  grok: { latest: () => npm('@xai-official/grok'), plan: selfUpdate('update') },
  // `opencode upgrade` stays on the installed major: 1.x ships as opencode-ai, 2.x as @opencode/cli.
  opencode: {
    latest: openCodeRelease,
    plan: selfUpdate('upgrade')
  },
  opencode2: { latest: openCodeRelease, plan: selfUpdate('upgrade') },
  omp: { latest: () => npm('@oh-my-pi/pi-coding-agent'), plan: selfUpdate('update') },
  // An npm install's loader runs the newest copy in Copilot's package cache.
  copilot: {
    updatesOutsideLauncher: true,
    latest: (_, path) => {
      const keg = copilotBrewCask(path)
      return keg ? { kind: 'brew', keg, cask: true } : npm('@github/copilot')
    },
    plan: copilotUpdatePlan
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
    // The build hash would read as a prerelease of the date it was built on.
    parseVersion: (output) => parseCliVersion(output)?.split('-')[0] ?? null,
    latest: () => ({ kind: 'acp-registry', id: 'cursor' }),
    plan: selfUpdate('update')
  },
  // `hermes update` restarts the profile's gateways, which serve its open chats, so the user runs it.
  // It updates the checkout the launcher execs and leaves the launcher itself untouched.
  hermes: {
    updatesOutsideLauncher: true,
    latest: () => ({ kind: 'github', repo: 'NousResearch/hermes-agent', tagPrefix: 'v' }),
    plan: () => ({ runnable: false, command: 'hermes update' })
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
  // Both upgrade the way they were installed, as OpenCode 1.x does.
  kilo: { latest: () => npm('@kilocode/cli'), plan: selfUpdate('upgrade') },
  'mimo-code': { latest: () => npm('@mimo-ai/cli'), plan: selfUpdate('upgrade') },
  // The standalone launcher runs the newest copy in its own folder.
  'qwen-code': {
    updatesOutsideLauncher: true,
    latest: () => npm('@qwen-code/qwen-code'),
    plan: (installed, realPath) =>
      packageManagerPlan(homebrewUpgradeCommand('qwen-code', realPath)) ??
      packageManagerPlan(
        realPath.replaceAll('\\', '/').includes('/node_modules/@qwen-code/qwen-code/')
          ? 'npm install -g @qwen-code/qwen-code@latest'
          : null
      ) ??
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
  antigravity: { latest: () => ({ kind: 'agy' }), plan: selfUpdate('update') }
}

export function agentCliUpdateDefinition(agent: AgentCliUpdateAgent): AgentCliUpdateDefinition {
  return AGENT_CLI_UPDATE_DEFINITIONS[agent]
}

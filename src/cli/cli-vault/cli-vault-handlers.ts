import { spawnProcess } from '@orca/process-host'
import { constants as osConstants } from 'node:os'
import path from 'node:path'
import {
  CLI_VAULT_RPC_TIMEOUT_MS,
  type CliVaultListResult,
  type CliVaultRunResult
} from '../../shared/cli-vault/cli-vault-types'
import { readInjectedBotToken } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import type { AgentSecretSandboxStatus } from '../../shared/agent-secrets/agent-secret-sandbox'
import { wrapCommandInAgentSecretSandbox } from '../../shared/agent-secrets/agent-secret-sandbox'
import type {
  ProjectSecretsListResult,
  ProjectSecretsRunResult
} from '../../shared/cli-vault/project-secrets-agent-types'
import type { CommandHandler, HandlerContext } from '../dispatch/dispatch'
import {
  getOptionalStringFlag,
  getRepeatedStringFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { trailingCommand } from '../arguments/trailing-command'
import { printResult } from '../output/command-result-output'
import { getActiveProfileStateLocation } from '../profiles/profile-state-location'
import { RuntimeClientError } from '../runtime/connection/types'

function localOrcaVaultDirs(
  userDataPath: string | undefined,
  shieldHiddenPaths: readonly string[] = []
): string[] {
  if (!userDataPath) {
    return []
  }
  const root = path.resolve(userDataPath)
  const vaultNames = ['cli-vault', 'api-keys', 'browser-passwords']
  const dirs = new Set<string>([
    ...vaultNames.map((name) => path.join(root, name)),
    path.join(root, 'global-secrets-config.json'),
    path.join(root, 'project-secret-bindings.json')
  ])
  try {
    const location = getActiveProfileStateLocation(root)
    if (location) {
      const profileDir = path.dirname(location.databaseFile)
      dirs.add(profileDir)
      for (const name of vaultNames) {
        dirs.add(path.join(profileDir, name))
      }
    }
  } catch {
    // Fall back to root-level vault paths + desktop-reported hidden paths.
  }
  for (const hiddenPath of shieldHiddenPaths) {
    const resolved = path.resolve(hiddenPath)
    const rel = path.relative(root, resolved)
    if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
      dirs.add(resolved)
    }
  }
  return [...dirs]
}

function assertLocalRuntime({ client }: HandlerContext): void {
  if (client.isRemote || process.env.ORCA_CLI_CWD) {
    throw new RuntimeClientError(
      'cli_vault_unsupported',
      'CLI vault and sealed project secrets work only with Orca on this computer.'
    )
  }
}

function botTokenParam(): { botToken?: string } {
  const botToken = readInjectedBotToken()
  return botToken ? { botToken } : {}
}

function parseOptionalTimeout(raw: string | undefined): number | undefined {
  if (raw === undefined) {
    return undefined
  }
  const parsed = Number.parseInt(raw, 10)
  if (!Number.isFinite(parsed) || parsed < 5_000) {
    throw new RuntimeClientError('invalid_argument', '--timeout must be an integer >= 5000 (ms).')
  }
  return parsed
}

function formatCliList(result: CliVaultListResult): string {
  if (result.status !== 'ok') {
    return `status: ${result.status}\n${result.detail}`
  }
  if (result.profiles.length === 0) {
    return 'No vaulted CLI profiles available to agents. Import or sign in under Settings > Secrets & Vault.'
  }
  return result.profiles
    .map((p) => {
      const uses =
        p.dailyLimit === null ? `${p.usedToday} today` : `${p.usedToday}/${p.dailyLimit} today`
      const scopeTag =
        !p.scope || p.scope.kind === 'global'
          ? 'scope=global'
          : p.scope.kind === 'project'
            ? `scope=project:${p.scope.projectName || p.scope.projectId}`
            : `scope=folder:${p.scope.pathScope}`
      return `${p.name}  ${p.provider}  ${p.accountLabel}  ${scopeTag}  access=${p.accessMode}  ${uses}`
    })
    .join('\n')
}

function formatShieldStatus(status: AgentSecretSandboxStatus): string {
  return [
    `available: ${status.available}`,
    `autoShieldEnabled: ${status.enabled === true}`,
    `backend: ${status.backend}`,
    `pidIsolation: ${status.pidIsolation}`,
    `detail: ${status.detail}`,
    `hiddenPaths (${status.hiddenPaths.length}):`,
    ...status.hiddenPaths.map((p) => `  - ${p}`)
  ].join('\n')
}

function formatProjectSecretsList(result: ProjectSecretsListResult): string {
  if (result.status !== 'ok') {
    return `status: ${result.status}\n${result.detail}`
  }
  if (result.secrets.length === 0) {
    return `Project "${result.projectName}" has no declared secrets.`
  }
  return [
    `Project: ${result.projectName} (${result.projectId})`,
    ...result.secrets.map((s) => {
      const scopeTag =
        s.scope === 'global'
          ? 'scope=global'
          : s.scope === 'folder' && s.pathScope
            ? `scope=folder:${s.pathScope}`
            : 'scope=project'
      return `  ${s.name}  ${scopeTag}  exposure=${s.agentExposure}  bound=${s.bound ? 'yes' : 'no'}${s.required ? '  required' : ''}`
    })
  ].join('\n')
}

export const CLI_VAULT_HANDLERS: Record<string, CommandHandler> = {
  'cli list': async (context) => {
    assertLocalRuntime(context)
    const response = await context.client.call<CliVaultListResult>('cliVault.list', {})
    printResult(response, context.json, formatCliList)
    if (response.result.status !== 'ok') {
      process.exitCode = 1
    }
  },
  'cli run': async (context) => {
    assertLocalRuntime(context)
    const profile = getRequiredStringFlag(context.flags, 'profile')
    const cwd = getOptionalStringFlag(context.flags, 'cwd') ?? context.cwd
    const timeoutMs = parseOptionalTimeout(getOptionalStringFlag(context.flags, 'timeout'))
    const args = trailingCommand()
    if (!args || args.length === 0) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Put the CLI arguments after `--`: orca cli run --profile NAME -- <args...>.'
      )
    }
    const response = await context.client.call<CliVaultRunResult>(
      'cliVault.run',
      {
        profile,
        args,
        cwd,
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        ...botTokenParam()
      },
      { timeoutMs: CLI_VAULT_RPC_TIMEOUT_MS }
    )
    if (context.json) {
      printResult(response, true, () => '')
      process.exitCode = response.result.status === 'ok' ? response.result.exitCode : 1
      return
    }
    if (response.result.status !== 'ok') {
      process.stderr.write(`status: ${response.result.status}\n${response.result.detail}\n`)
      process.exitCode = 1
      return
    }
    if (response.result.stdout) {
      process.stdout.write(response.result.stdout)
    }
    if (response.result.stderr) {
      process.stderr.write(response.result.stderr)
    }
    if (response.result.warning) {
      process.stderr.write(`[cli-vault warning] ${response.result.warning}\n`)
    }
    process.exitCode = response.result.exitCode
  },
  'cli shield-status': async (context) => {
    assertLocalRuntime(context)
    const response = await context.client.call<AgentSecretSandboxStatus>(
      'cliVault.shieldStatus',
      {}
    )
    printResult(response, context.json, formatShieldStatus)
  },
  'secrets list': async (context) => {
    assertLocalRuntime(context)
    const projectId = getOptionalStringFlag(context.flags, 'project')
    const response = await context.client.call<ProjectSecretsListResult>('projectSecrets.list', {
      ...(projectId ? { projectId } : {}),
      ...(context.cwd ? { cwd: context.cwd } : {})
    })
    printResult(response, context.json, formatProjectSecretsList)
    if (response.result.status !== 'ok') {
      process.exitCode = 1
    }
  },
  'secrets run': async (context) => {
    assertLocalRuntime(context)
    const projectId = getOptionalStringFlag(context.flags, 'project')
    const secretNames = getRepeatedStringFlag(context.flags, 'secret')
    const timeoutMs = parseOptionalTimeout(getOptionalStringFlag(context.flags, 'timeout'))
    const command = trailingCommand()
    if (!command || command.length === 0 || !command[0]) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Put the command after `--`: orca secrets run -- <command> [args...].'
      )
    }
    const response = await context.client.call<ProjectSecretsRunResult>(
      'projectSecrets.run',
      {
        ...(projectId ? { projectId } : {}),
        ...(secretNames.length > 0 ? { secretNames } : {}),
        command,
        cwd: context.cwd,
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        ...botTokenParam()
      },
      { timeoutMs: CLI_VAULT_RPC_TIMEOUT_MS }
    )
    if (context.json) {
      printResult(response, true, () => '')
      process.exitCode = response.result.status === 'ok' ? response.result.exitCode : 1
      return
    }
    if (response.result.status !== 'ok') {
      process.stderr.write(`status: ${response.result.status}\n${response.result.detail}\n`)
      process.exitCode = 1
      return
    }
    if (response.result.stdout) {
      process.stdout.write(response.result.stdout)
    }
    if (response.result.stderr) {
      process.stderr.write(response.result.stderr)
    }
    process.exitCode = response.result.exitCode
  },
  'sandbox run': async (context) => {
    assertLocalRuntime(context)
    const command = trailingCommand()
    if (!command || command.length === 0 || !command[0]) {
      throw new RuntimeClientError(
        'invalid_argument',
        'Put the command after `--`: orca sandbox run -- <command> [args...].'
      )
    }
    const shield = await context.client.call<AgentSecretSandboxStatus>('cliVault.shieldStatus', {})
    const extraHomeSubpaths = (shield.result.homePathOptions ?? []).map((opt) => opt.subpath)
    const wrapped = await wrapCommandInAgentSecretSandbox(
      command,
      localOrcaVaultDirs(context.client.userDataPath, shield.result.hiddenPaths),
      {
        config: shield.result.config,
        cwd: context.cwd,
        extraHomeSubpaths
      }
    )
    if (!wrapped.ok) {
      process.stderr.write(`orca sandbox run: ${wrapped.detail}\n`)
      process.exitCode = 1
      return
    }
    const child = spawnProcess({
      program: wrapped.spec.program,
      args: wrapped.spec.args,
      cwd: context.cwd,
      env: process.env,
      stdio: 'inherit'
    })
    const forward = (signal: NodeJS.Signals) => () => child.kill(signal)
    const [onInt, onTerm] = [forward('SIGINT'), forward('SIGTERM')]
    process.on('SIGINT', onInt).on('SIGTERM', onTerm)
    process.exitCode = await new Promise<number>((resolve) => {
      child.on('error', (error: NodeJS.ErrnoException) => {
        process.stderr.write(
          `orca sandbox run: could not start ${wrapped.spec.program} (${error.code ?? 'error'})\n`
        )
        resolve(126)
      })
      child.on('close', (code, signal) => {
        process.off('SIGINT', onInt).off('SIGTERM', onTerm)
        resolve(code ?? (signal ? 128 + (osConstants.signals[signal] ?? 1) : 1))
      })
    })
  }
}

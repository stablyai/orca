import fs from 'node:fs/promises'
import path from 'node:path'
import type { TaskFolderMemberCheckout } from '../../../../shared/project/task-folder/task-folder-types'
import type { WorkspaceHookOwner } from '../../../../shared/workspace-setup/hooks/workspace-hook-owner'
import type { CreateWorktreeArgs, SetupDecision } from '../../../../shared/worktree/create-types'
import { getSetupTrustContent } from '../../../../shared/workspace-setup/hooks/orca-hook-setup-config'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../../../shared/execution-host/execution-host'
import { resolveHookCommandSourcePolicy } from '../../../../shared/workspace-setup/hooks/hook-command-source-policy'
import {
  isShebangLine,
  parseSetupScriptShebang,
  scriptDeclaresPosixShell,
  stripLeadingShebangLine
} from '../../../../shared/workspace-setup/setup-script-shebang'
import { WINDOWS_SETUP_CHAIN_LABEL } from '../../../workspace-hooks/setup-runner-script-text'
import type { SetupScriptRunner } from '../../../workspace-hooks/worktree-runner-script'
import { getEffectiveSetupRunPolicy } from '../../../workspace-hooks/effective-hook-config'
import { readNodeFileWithinLimit } from '../../../../shared/file-content/node-bounded-file-reader'
import { MAX_ORCA_YAML_BYTES } from '../../../../shared/workspace-setup/orca-yaml-file-limit'
import { parseOrcaYaml } from '../../../../shared/workspace-setup/orca-yaml'
import { hashOrcaHookTrustContent } from '../../../workspace-hooks/created-worktree-setup-trust'

export type CompanionSetupStep = {
  memberId: string
  displayName: string
  sourcePath: string
  checkoutPath: string
  script: string
}

export type ResolveCompanionSetupResult = {
  steps: CompanionSetupStep[]
  unapprovedMembers?: string[]
  skippedByPolicy?: string[]
}

function shellSingleQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`
}

function sanitizeWindowsCmdEnvValue(value: string): string {
  return value.replaceAll(/["\r\n]/g, '').replaceAll('%', '%%')
}

function windowsCmdQuote(value: string): string {
  return `"${value.replaceAll(/["\r\n]/g, '').replaceAll('%', '%%')}"`
}

async function readCompanionHooks(checkoutPath: string) {
  try {
    const file = path.join(checkoutPath, 'orca.yaml')
    const entry = await fs.lstat(file)
    if (!entry.isFile()) {
      return null
    }
    const { buffer, stats } = await readNodeFileWithinLimit(file, MAX_ORCA_YAML_BYTES, {
      regularFileOnly: true
    })
    return entry.dev === stats.dev && entry.ino === stats.ino
      ? parseOrcaYaml(buffer.toString('utf8'))
      : null
  } catch {
    return null
  }
}

/** Collect trust-checked `orca.yaml` setup scripts for companion primary git members. */
export async function resolveTrustedCompanionSetupSteps(args: {
  anchorRepo: WorkspaceHookOwner
  anchorCheckoutPath: string
  members: readonly TaskFolderMemberCheckout[]
  setupDecision: SetupDecision | undefined
  approvals?: CreateWorktreeArgs['companionSetupApprovals']
  getRegisteredMemberRepo?: (repoId: string) => WorkspaceHookOwner | undefined
}): Promise<ResolveCompanionSetupResult> {
  if (args.setupDecision === 'skip') {
    return { steps: [] }
  }
  const anchorPolicy = resolveHookCommandSourcePolicy(
    args.anchorRepo.hookSettings?.commandSourcePolicy,
    { hasLocalScript: Boolean(args.anchorRepo.hookSettings?.scripts.setup?.trim()) }
  )
  if (anchorPolicy === 'local-only') {
    return { steps: [] }
  }

  const normalizedAnchor = path.resolve(args.anchorCheckoutPath)
  const unapprovedMembers: string[] = []
  const skippedByPolicy: string[] = []
  const steps: CompanionSetupStep[] = []

  for (const member of args.members) {
    if (member.kind !== 'git' || path.resolve(member.checkoutPath) === normalizedAnchor) {
      continue
    }
    const registeredRepo = member.repoId ? args.getRegisteredMemberRepo?.(member.repoId) : undefined
    if (registeredRepo) {
      const memberPolicy = resolveHookCommandSourcePolicy(
        registeredRepo.hookSettings?.commandSourcePolicy,
        { hasLocalScript: Boolean(registeredRepo.hookSettings?.scripts.setup?.trim()) }
      )
      if (memberPolicy === 'local-only') {
        continue
      }
    }

    const hooks = await readCompanionHooks(member.checkoutPath)
    const script = hooks?.scripts?.setup?.trim()
    if (!script) {
      continue
    }

    const approval = args.approvals?.find(
      (entry) => entry.repoId === member.repoId && entry.sourcePath === member.sourcePath
    )
    if (
      !approval ||
      !registeredRepo ||
      registeredRepo.id !== member.repoId ||
      registeredRepo.id === args.anchorRepo.id ||
      registeredRepo.path !== member.sourcePath ||
      registeredRepo.kind === 'folder' ||
      getRepoExecutionHostId(registeredRepo) !== LOCAL_EXECUTION_HOST_ID ||
      (approval.hashes !== 'all' &&
        !approval.hashes.includes(hashOrcaHookTrustContent(getSetupTrustContent(hooks))))
    ) {
      unapprovedMembers.push(member.displayName)
      continue
    }

    // Choosing Run for the initial repo does not override a companion's own setup policy.
    if (getEffectiveSetupRunPolicy(registeredRepo) !== 'run-by-default') {
      skippedByPolicy.push(member.displayName)
      continue
    }
    steps.push({
      memberId: member.memberId,
      displayName: member.displayName,
      sourcePath: member.sourcePath,
      checkoutPath: member.checkoutPath,
      script
    })
  }

  return { steps, unapprovedMembers, ...(skippedByPolicy.length ? { skippedByPolicy } : {}) }
}

/** Chain the repos' setup scripts in one runner, each in its own scope so `exit 0` ends only its repo. */
export function buildChainedTaskFolderSetupScript(args: {
  anchorScript: string | undefined
  companionSteps: readonly CompanionSetupStep[]
  resolveRunner: (script: string) => SetupScriptRunner
}): string | undefined {
  const { anchorScript, companionSteps } = args
  if (companionSteps.length === 0) {
    return anchorScript
  }
  const anchor = anchorScript?.trim() ? anchorScript : undefined
  const scripts = [...(anchor ? [anchor] : []), ...companionSteps.map((step) => step.script)]
  // One runner serves every repo, so a script without a shell line keeps them all on the default shell.
  const runner = args.resolveRunner(
    scripts.find((script) => !scriptDeclaresPosixShell(script)) ?? scripts[0]
  )
  if (runner.family === 'posix') {
    return chainPosixSteps(anchor, companionSteps, runner.toShellPath)
  }
  // A bare "#!" makes the cmd runner refuse with its explanation before any repo's setup starts.
  return scripts.some(isShebangLine) ? '#!' : chainWindowsCmdSteps(anchor, companionSteps)
}

function chainWindowsCmdSteps(
  anchorScript: string | undefined,
  companionSteps: readonly CompanionSetupStep[]
): string {
  const calls = [WINDOWS_SETUP_CHAIN_LABEL]
  const subroutines: string[] = []
  const addSubroutine = (...lines: string[]): void => {
    const label = `:orca_setup_repo_${subroutines.length + 1}`
    calls.push(`call ${label}`)
    subroutines.push([label, 'setlocal', ...lines, 'goto :eof'].join('\r\n'))
  }

  if (anchorScript) {
    addSubroutine(anchorScript)
  }
  for (const step of companionSteps) {
    calls.push(`echo ==^> [Repository ${subroutines.length + 1}] Running setup script`)
    calls.push(`pushd ${windowsCmdQuote(step.checkoutPath)} || exit /b 1`)
    const rootPath = sanitizeWindowsCmdEnvValue(step.sourcePath)
    const checkoutPath = sanitizeWindowsCmdEnvValue(step.checkoutPath)
    addSubroutine(
      `set "ORCA_ROOT_PATH=${rootPath}"`,
      `set "ORCA_WORKTREE_PATH=${checkoutPath}"`,
      `set "CONDUCTOR_ROOT_PATH=${rootPath}"`,
      `set "CONDUCTOR_WORKSPACE_PATH=${checkoutPath}"`,
      `set "GHOSTX_ROOT_PATH=${rootPath}"`,
      step.script
    )
    calls.push('popd')
  }
  return [...calls, 'goto :eof', ...subroutines].join('\r\n')
}

function chainPosixSteps(
  anchorScript: string | undefined,
  companionSteps: readonly CompanionSetupStep[],
  toShellPath: SetupScriptRunner['toShellPath']
): string {
  // A shebang on the outer runner would apply the anchor's options to every repo.
  const blocks = ['#!/usr/bin/env bash']
  if (anchorScript) {
    blocks.push(['(', ...posixStepBody(anchorScript), ')'].join('\n'))
  }
  for (const step of companionSteps) {
    const checkoutPath = shellSingleQuote(toShellPath(step.checkoutPath))
    blocks.push(
      [
        `printf '\\n==> [%s] Running setup script\\n' ${shellSingleQuote(step.displayName)}`,
        '(',
        `  cd ${checkoutPath} || exit 1`,
        `  export ORCA_ROOT_PATH=${shellSingleQuote(toShellPath(step.sourcePath))}`,
        `  export ORCA_WORKTREE_PATH=${checkoutPath}`,
        '  export CONDUCTOR_ROOT_PATH="$ORCA_ROOT_PATH" GHOSTX_ROOT_PATH="$ORCA_ROOT_PATH"',
        '  export CONDUCTOR_WORKSPACE_PATH="$ORCA_WORKTREE_PATH"',
        ...posixStepBody(step.script),
        ')'
      ].join('\n')
    )
  }
  return blocks.join('\n\n')
}

function posixStepBody(script: string): string[] {
  const options = bashOptions(script)
  // Bash rejects an empty subshell, including one containing only comments.
  return [options.length ? `set ${options.join(' ')}` : ':', stripLeadingShebangLine(script)]
}

function bashOptions(script: string): string[] {
  const shebang = parseSetupScriptShebang(script)
  if (!shebang || shebang.interpreter === 'bash') {
    return shebang?.shellOptions ?? []
  }
  const options: string[] = []
  // Keep the flags POSIX `set` defines; a named option (`-o ksharrays`) may exist in one shell only.
  for (let index = 0; index < shebang.shellOptions.length; index += 1) {
    const option = shebang.shellOptions[index] ?? ''
    const flags = option.slice(1).replace(/[^abefhmnuvxC]/g, '')
    if (flags) {
      options.push(option[0] + flags)
    }
    // `-o name` / `-euo name`: the name is the next token.
    if (option.endsWith('o')) {
      index += 1
    }
  }
  return options
}

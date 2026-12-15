import fs from 'node:fs/promises'
import path from 'node:path'
import type { TaskFolderMemberCheckout } from '../../../../shared/project/task-folder/task-folder-types'
import type { WorkspaceHookOwner } from '../../../../shared/workspace-setup/hooks/workspace-hook-owner'
import type { SetupDecision, SetupTrustMismatch } from '../../../../shared/worktree/create-types'
import type { ApprovedSetupHashes } from '../../../../shared/worktree/creation/approved-setup-hashes'
import { resolveHookCommandSourcePolicy } from '../../../../shared/workspace-setup/hooks/hook-command-source-policy'
import {
  isShebangLine,
  parseSetupScriptShebang,
  scriptDeclaresPosixShell,
  stripLeadingShebangLine
} from '../../../../shared/workspace-setup/setup-script-shebang'
import type { SetupScriptRunner } from '../../../workspace-hooks/worktree-runner-script'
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
  untrustedMismatch?: SetupTrustMismatch
}

function shellSingleQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`
}

function sanitizeWindowsCmdEnvValue(value: string): string {
  return value.replaceAll(/["\r\n]/g, '').replaceAll('%', '%%')
}

function escapeWindowsCmdEchoText(value: string): string {
  return value.replaceAll(/([&|<>^%!])/g, '^$1').replaceAll(/[\r\n]/g, ' ')
}

function windowsCmdQuote(value: string): string {
  return `"${value.replaceAll(/["\r\n]/g, '').replaceAll('%', '%%')}"`
}

async function readCompanionSetupScript(checkoutPath: string): Promise<string | null> {
  try {
    const raw = await fs.readFile(path.join(checkoutPath, 'orca.yaml'), 'utf8')
    const script = parseOrcaYaml(raw)?.scripts?.setup?.trim()
    return script || null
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
  approved: ApprovedSetupHashes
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
  const hasApprovalFilter =
    args.approved.approvedSetupHash !== undefined ||
    (args.approved.approvedSetupHashes?.length ?? 0) > 0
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

    const script = await readCompanionSetupScript(member.checkoutPath)
    if (!script) {
      continue
    }

    const contentHash = hashOrcaHookTrustContent(script)
    const approved =
      hasApprovalFilter &&
      (contentHash === args.approved.approvedSetupHash ||
        args.approved.approvedSetupHashes?.includes(contentHash) === true)
    if (!approved) {
      // Always fail closed: companion orca.yaml scripts require explicit hash approval.
      return { steps: [], untrustedMismatch: { contentHash, scriptContent: script } }
    }

    steps.push({
      memberId: member.memberId,
      displayName: member.displayName,
      sourcePath: member.sourcePath,
      checkoutPath: member.checkoutPath,
      script
    })
  }

  return { steps }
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
  const calls: string[] = []
  const subroutines: string[] = []
  const addSubroutine = (...lines: string[]): void => {
    const label = `:orca_setup_repo_${subroutines.length + 1}`
    calls.push(`call ${label}`)
    subroutines.push([label, ...lines, 'goto :eof'].join('\r\n'))
  }

  if (anchorScript) {
    addSubroutine(anchorScript)
  }
  for (const step of companionSteps) {
    calls.push(`echo ==^> [${escapeWindowsCmdEchoText(step.displayName)}] Running setup script`)
    addSubroutine(
      'setlocal',
      `pushd ${windowsCmdQuote(step.checkoutPath)} || exit /b 1`,
      `set "ORCA_ROOT_PATH=${sanitizeWindowsCmdEnvValue(step.sourcePath)}"`,
      `set "ORCA_WORKTREE_PATH=${sanitizeWindowsCmdEnvValue(step.checkoutPath)}"`,
      step.script,
      'popd',
      'endlocal'
    )
  }
  return [...calls, 'goto :eof', ...subroutines].join('\r\n')
}

function chainPosixSteps(
  anchorScript: string | undefined,
  companionSteps: readonly CompanionSetupStep[],
  toShellPath: SetupScriptRunner['toShellPath']
): string {
  const anchorBody = stripLeadingShebangLine(anchorScript ?? '')
  // The runner picks its shell and options from the first line.
  const shebang = anchorScript
    ? anchorScript.slice(0, anchorScript.length - anchorBody.length).trimEnd()
    : '#!/usr/bin/env bash'
  const blocks = shebang ? [shebang] : []
  if (anchorScript) {
    // Bash rejects an empty ( ), so a comment-only script needs the no-op.
    blocks.push(['(', '  :', anchorBody, ')'].join('\n'))
  }
  for (const step of companionSteps) {
    const checkoutPath = shellSingleQuote(toShellPath(step.checkoutPath))
    // Inside the subshell the script's own shebang is only a comment, so its options need a set.
    // buildPosixRunnerScript runs the whole chain under bash, whatever the anchor's shebang says.
    const options = optionsTheRunnerTakes(parseSetupScriptShebang(step.script), 'bash')
    blocks.push(
      [
        `printf '\\n==> [%s] Running setup script\\n' ${shellSingleQuote(step.displayName)}`,
        '(',
        `  cd ${checkoutPath} || exit 1`,
        `  export ORCA_ROOT_PATH=${shellSingleQuote(toShellPath(step.sourcePath))}`,
        `  export ORCA_WORKTREE_PATH=${checkoutPath}`,
        ...(options.length > 0 ? [`  set ${options.join(' ')}`] : []),
        step.script,
        ')'
      ].join('\n')
    )
  }
  return blocks.join('\n\n')
}

/** The script's options the runner's shell accepts: all from its own shell, else only POSIX flags. */
function optionsTheRunnerTakes(
  shebang: ReturnType<typeof parseSetupScriptShebang>,
  runnerShell: string
): string[] {
  if (!shebang || shebang.interpreter === runnerShell) {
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

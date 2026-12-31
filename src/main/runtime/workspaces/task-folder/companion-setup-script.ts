import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { TaskFolderMemberCheckout } from '#shared/project/task-folder/task-folder-types'
import type { WorkspaceHookOwner } from '#shared/workspace-setup/hooks/workspace-hook-owner'
import type { CreateWorktreeArgs, SetupDecision } from '#shared/worktree/create-types'
import { isOrcaHookContentApproved } from '#shared/workspace-setup/hooks/orca-hook-trust-entries'
import type { PersistedTrustedOrcaHooks } from '#shared/workspace-setup/orca-yaml-hook-types'
import { getSetupTrustContent } from '#shared/workspace-setup/hooks/orca-hook-setup-config'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import { resolveHookCommandSourcePolicy } from '#shared/workspace-setup/hooks/hook-command-source-policy'
import {
  isShebangLine,
  parseSetupScriptShebang,
  scriptDeclaresPosixShell,
  stripLeadingShebangLine
} from '#shared/workspace-setup/setup-script-shebang'
import {
  devcontainerSetup,
  posixDevcontainerSetup,
  windowsDevcontainerSetup
} from '../../../workspace-hooks/devcontainer-setup'
import { WINDOWS_SETUP_CHAIN_LABEL } from '../../../workspace-hooks/setup-runner-script-text'
import type { SetupScriptRunner } from '../../../workspace-hooks/worktree-runner-script'
import { getEffectiveSetupRunPolicy } from '../../../workspace-hooks/effective-hook-config'
import { readNodeFileWithinLimit } from '#shared/file-content/node-bounded-file-reader'
import { MAX_ORCA_YAML_BYTES } from '#shared/workspace-setup/orca-yaml-file-limit'
import { parseOrcaYamlFile } from '#shared/workspace-setup/orca-yaml'
import { getSetupPathEnv } from '../../../workspace-hooks/setup-hook-env-vars'
import { getCommittedStoreTrustedOrcaHooks } from '../../client/mutate-trusted-orca-hooks'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import { hashOrcaHookTrustContent } from '../../../workspace-hooks/created-worktree-setup-trust'

type CompanionSetupStep = {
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
  invalidYamlWarning?: string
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
      ? parseOrcaYamlFile(buffer.toString('utf8'))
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
  getCommittedTrust: () => {
    repos: readonly WorkspaceHookOwner[]
    trustedOrcaHooks: PersistedTrustedOrcaHooks
  }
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
  const invalidYamlMembers: string[] = []
  const steps: CompanionSetupStep[] = []

  const candidates: (
    | { member: TaskFolderMemberCheckout; script: string; hash: string }
    | { member: TaskFolderMemberCheckout; script: null; hash?: never }
  )[] = []
  for (const member of args.members) {
    if (member.kind !== 'git' || path.resolve(member.checkoutPath) === normalizedAnchor) {
      continue
    }
    const hooks = await readCompanionHooks(member.checkoutPath)
    const script = hooks?.scripts?.setup?.trim()
    if (hooks === undefined) {
      candidates.push({ member, script: null })
    } else if (hooks && script) {
      candidates.push({
        member,
        script,
        hash: hashOrcaHookTrustContent(getSetupTrustContent(hooks))
      })
    }
  }

  // Grants may have been revoked while the checkout and its hooks were loading.
  const { repos, trustedOrcaHooks } = args.getCommittedTrust()
  for (const { member, script, hash } of candidates) {
    const matches = repos.filter((repo) => repo.id === member.repoId)
    const registeredRepo = matches.length === 1 ? matches[0] : undefined
    if (registeredRepo) {
      const memberPolicy = resolveHookCommandSourcePolicy(
        registeredRepo.hookSettings?.commandSourcePolicy,
        { hasLocalScript: Boolean(registeredRepo.hookSettings?.scripts.setup?.trim()) }
      )
      if (memberPolicy === 'local-only') {
        continue
      }
    }

    const isLocalCompanion =
      registeredRepo &&
      registeredRepo.id !== args.anchorRepo.id &&
      registeredRepo.path === member.sourcePath &&
      registeredRepo.kind !== 'folder' &&
      getRepoExecutionHostId(registeredRepo) === LOCAL_EXECUTION_HOST_ID
    if (script === null) {
      if (isLocalCompanion && getEffectiveSetupRunPolicy(registeredRepo) === 'run-by-default') {
        invalidYamlMembers.push(member.displayName)
      }
      continue
    }

    const approval = args.approvals?.find(
      (entry) => entry.repoId === member.repoId && entry.sourcePath === member.sourcePath
    )
    if (
      !approval ||
      !isLocalCompanion ||
      (approval.hashes !== 'all' && !approval.hashes.includes(hash)) ||
      (!trustedOrcaHooks[registeredRepo.id]?.all &&
        !isOrcaHookContentApproved(trustedOrcaHooks, registeredRepo.id, 'setup', hash))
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

  const invalidYamlWarning = invalidYamlMembers.length
    ? `Could not parse orca.yaml for ${summarizeCompanionNames(invalidYamlMembers)} while checking for shared setup.`
    : undefined
  return {
    steps,
    unapprovedMembers,
    ...(skippedByPolicy.length ? { skippedByPolicy } : {}),
    ...(invalidYamlWarning ? { invalidYamlWarning } : {})
  }
}

const MAX_NAMED_COMPANIONS = 3

function summarizeCompanionNames(names: string[]): string {
  const shown =
    names.length > MAX_NAMED_COMPANIONS ? names.slice(0, MAX_NAMED_COMPANIONS - 1) : names
  const more = names.length - shown.length
  return `${shown.join(', ')}${more > 0 ? ` and ${more} more` : ''}`
}

/** Reports setup omissions and config parse failures for a managed create. */
export async function companionSetupNotRunWarning(
  args: Omit<
    Parameters<typeof resolveTrustedCompanionSetupSteps>[0],
    'approvals' | 'getCommittedTrust'
  > & { store: RuntimeStore }
): Promise<string | undefined> {
  const { store, ...create } = args
  const hostId = getRepoExecutionHostId(args.anchorRepo)
  const {
    steps,
    unapprovedMembers = [],
    skippedByPolicy = [],
    invalidYamlWarning
  } = await resolveTrustedCompanionSetupSteps({
    ...create,
    getCommittedTrust: () => ({
      repos: store.getRepos().filter((repo) => getRepoExecutionHostId(repo) === hostId),
      trustedOrcaHooks: getCommittedStoreTrustedOrcaHooks(store)
    })
  })
  const names = [...steps.map((step) => step.displayName), ...unapprovedMembers, ...skippedByPolicy]
  const notRunWarning = names.length
    ? `Setup did not run for ${summarizeCompanionNames(names)}. Run it in each linked repository if needed.`
    : undefined
  return [notRunWarning, invalidYamlWarning].filter(Boolean).join(' ') || undefined
}

/** Chain the repos' setup scripts in one runner, each in its own scope so `exit 0` ends only its repo. */
export function buildChainedTaskFolderSetupScript(args: {
  anchorRepo?: WorkspaceHookOwner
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
  // Preserve imported step boundaries before wrapping the anchor in a per-repo scope.
  const steps = anchor && args.anchorRepo ? devcontainerSetup(args.anchorRepo, anchor) : undefined
  if (runner.family === 'posix') {
    return chainPosixSteps(
      anchor,
      companionSteps,
      runner.toShellPath,
      steps && posixDevcontainerSetup(steps)
    )
  }
  // A bare "#!" makes the cmd runner refuse with its explanation before any repo's setup starts.
  if (scripts.some(isShebangLine)) {
    return '#!'
  }
  // The Windows runner adds failure checks when it renders the entire chain.
  return chainWindowsCmdSteps(steps ? windowsDevcontainerSetup(steps) : anchor, companionSteps)
}

function chainWindowsCmdSteps(
  anchorScript: string | undefined,
  companionSteps: readonly CompanionSetupStep[]
): string {
  const calls = [WINDOWS_SETUP_CHAIN_LABEL]
  const subroutines: string[] = []
  const addSubroutine = (...lines: string[]): void => {
    const label = `:orca_setup_repo_${randomUUID()}`
    calls.push(`call ${label}`)
    subroutines.push([label, 'setlocal', ...lines, 'goto :eof'].join('\r\n'))
  }

  if (anchorScript) {
    addSubroutine(anchorScript)
  }
  for (const step of companionSteps) {
    calls.push(`echo ==^> [Repository ${subroutines.length + 1}] Running setup script`)
    calls.push(`pushd ${windowsCmdQuote(step.checkoutPath)} || exit /b 1`)
    const paths = Object.entries(getSetupPathEnv(step.sourcePath, step.checkoutPath))
    addSubroutine(
      ...paths.map(([key, value]) => `set "${key}=${sanitizeWindowsCmdEnvValue(value)}"`),
      step.script
    )
    calls.push('popd')
  }
  return [...calls, 'goto :eof', ...subroutines].join('\r\n')
}

function chainPosixSteps(
  anchorScript: string | undefined,
  companionSteps: readonly CompanionSetupStep[],
  toShellPath: SetupScriptRunner['toShellPath'],
  anchorBody?: string
): string {
  // A shebang on the outer runner would apply the anchor's options to every repo.
  const blocks = ['#!/usr/bin/env bash']
  if (anchorScript) {
    blocks.push(['(', ...posixStepBody(anchorScript, anchorBody), ')'].join('\n'))
  }
  for (const step of companionSteps) {
    const checkoutPath = toShellPath(step.checkoutPath)
    const paths = Object.entries(getSetupPathEnv(toShellPath(step.sourcePath), checkoutPath))
    blocks.push(
      [
        `printf '\\n==> [%s] Running setup script\\n' ${shellSingleQuote(step.displayName)}`,
        '(',
        `  cd ${shellSingleQuote(checkoutPath)} || exit 1`,
        ...paths.map(([key, value]) => `  export ${key}=${shellSingleQuote(value)}`),
        ...posixStepBody(step.script),
        ')'
      ].join('\n')
    )
  }
  return blocks.join('\n\n')
}

function posixStepBody(script: string, body = script): string[] {
  const shebang = parseSetupScriptShebang(script)
  const options = shebang?.shellOptions ?? []
  const commands = shebang?.envAssignments.length
    ? [`export ${shebang.envAssignments.join(' ')}`]
    : []
  if (shebang?.interpreter === 'bash' && options.length) {
    commands.push(`set ${options.join(' ')}`)
  } else {
    for (let index = 0; index < options.length; index += 1) {
      const option = options[index] ?? ''
      const flags = option.slice(1).replace(/[^abefhmnuvxC]/g, '')
      if (flags) {
        commands.push(`set ${option[0]}${flags}`)
      }
      // The parser pairs -o with a validated name. Bash may not know another shell's option.
      if (option.endsWith('o')) {
        commands.push(`set ${option[0]}o ${options[++index]} 2>/dev/null || :`)
      }
    }
  }
  // Parse one command at a time so shopt -s extglob can affect later lines inside the subshell.
  return [...commands, `builtin eval -- ${shellSingleQuote(stripLeadingShebangLine(body))}`]
}

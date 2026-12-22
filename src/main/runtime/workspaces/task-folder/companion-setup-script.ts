import fs from 'node:fs/promises'
import path from 'node:path'
import type { TaskFolderMemberCheckout } from '../../../../shared/project/task-folder/task-folder-types'
import type { WorkspaceHookOwner } from '../../../../shared/workspace-setup/hooks/workspace-hook-owner'
import type { SetupDecision, SetupTrustMismatch } from '../../../../shared/worktree/create-types'
import type { ApprovedSetupHashes } from '../../../../shared/worktree/creation/approved-setup-hashes'
import { resolveHookCommandSourcePolicy } from '../../../../shared/workspace-setup/hooks/hook-command-source-policy'
import { parseOrcaYaml } from '../../../../shared/workspace-setup/orca-yaml'
import { getSetupPathEnv } from '../../../workspace-hooks/setup-hook-env-vars'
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

/** Combine an optional anchor setup script with companion repo setup scripts in one runner script. */
export function buildChainedTaskFolderSetupScript(args: {
  anchorScript: string | undefined
  companionSteps: readonly CompanionSetupStep[]
  platform?: NodeJS.Platform
}): string | undefined {
  const { anchorScript, companionSteps, platform = process.platform } = args
  if (companionSteps.length === 0) {
    return anchorScript
  }

  const blocks: string[] = []
  if (anchorScript?.trim()) {
    blocks.push(anchorScript)
  }

  for (const step of companionSteps) {
    const paths = Object.entries(getSetupPathEnv(step.sourcePath, step.checkoutPath))
    if (platform === 'win32') {
      blocks.push(
        [
          `echo ==^> [${escapeWindowsCmdEchoText(step.displayName)}] Running setup script`,
          'setlocal',
          `pushd ${windowsCmdQuote(step.checkoutPath)} || exit /b 1`,
          ...paths.map(([key, value]) => `set "${key}=${sanitizeWindowsCmdEnvValue(value)}"`),
          step.script,
          'popd',
          'endlocal'
        ].join('\r\n')
      )
    } else {
      blocks.push(
        [
          `printf '\\n==> [%s] Running setup script\\n' ${shellSingleQuote(step.displayName)}`,
          '(',
          `  cd ${shellSingleQuote(step.checkoutPath)} || exit 1`,
          ...paths.map(([key, value]) => `  export ${key}=${shellSingleQuote(value)}`),
          step.script,
          ')'
        ].join('\n')
      )
    }
  }

  return blocks.join(platform === 'win32' ? '\r\n' : '\n\n')
}

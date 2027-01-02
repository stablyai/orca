import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { CommandHandler } from '../dispatch/dispatch'
import { resolveCallerFilePath } from '../arguments/caller-file-path'
import { getPresentStringFlag } from '../arguments/flags'
import { RuntimeClientError } from '../runtime/connection/types'
import { parseOrcaYaml, parseOrcaYamlFile } from '#shared/workspace-setup/orca-yaml'
import {
  getEphemeralVmRecipeResultConnection,
  type EphemeralVmRecipeDoctorCheck,
  type EphemeralVmRecipeDoctorResult
} from '#shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipes'
import { getEphemeralVmRecipeResultWarnings } from '#shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-diagnostics'
import { redactEphemeralVmRecipeDiagnosticText } from '#shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-diagnostic-redaction'
import {
  sliceAtCodeUnitLimit,
  sliceTailAtCodeUnitLimit
} from '#shared/text/surrogate-safe-text-slice'
// This module uses Node fs/path; exporting it through the shared barrel would break browser bundles.
import { doctorEphemeralVmRecipe } from '#shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-doctor'
import {
  runEphemeralVmRecipeCleanup,
  runEphemeralVmRecipeStart
} from '#shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-runner'
import type { OrcaVmRecipe } from '#shared/workspace-setup/orca-yaml-hook-types'

export const VM_HANDLERS: Record<string, CommandHandler> = {
  'vm recipe doctor': async ({ flags, cwd, json }) => {
    const recipeId = getStringFlag(flags, 'recipe-id')
    if (!recipeId) {
      throw new RuntimeClientError('invalid_argument', 'Missing recipe id.')
    }
    const repoPathFlag = getPresentStringFlag(flags, 'repo-path')
    const repoPath = repoPathFlag ? resolveCallerFilePath(repoPathFlag, cwd) : cwd
    const shouldProvision = flags.get('provision') === true || flags.get('connect') === true
    const result = shouldProvision
      ? await doctorRecipeWithProvision(repoPath, recipeId)
      : doctorRecipe(repoPath, recipeId)
    if (json) {
      console.log(JSON.stringify(result, null, 2))
    } else {
      console.log(formatDoctorResult(result))
    }
    if (!result.ok) {
      process.exitCode = 1
    }
  }
}

function doctorRecipe(repoPath: string, recipeId: string): DoctorResult {
  const yamlPath = join(repoPath, 'orca.yaml')
  if (!existsSync(yamlPath)) {
    return {
      recipeId,
      repoPath,
      ok: false,
      checks: [
        {
          id: 'orca_yaml.exists',
          status: 'fail',
          message: `No orca.yaml found at ${yamlPath}`,
          remediation: 'Add environmentRecipes to the repo orca.yaml.'
        }
      ]
    }
  }

  const hooks = parseOrcaYamlFile(readTextFile(yamlPath))
  if (hooks === undefined) {
    return {
      recipeId,
      repoPath,
      ok: false,
      checks: [
        {
          id: 'orca_yaml.parse',
          status: 'fail',
          message: 'orca.yaml could not be parsed.'
        }
      ]
    }
  }

  const parseCheck: EphemeralVmRecipeDoctorCheck = {
    id: 'orca_yaml.parse',
    status: hooks ? 'pass' : 'fail',
    message: hooks ? 'orca.yaml parsed successfully.' : 'orca.yaml has no supported Orca config.',
    ...(hooks ? {} : { remediation: 'Add an environmentRecipes entry to orca.yaml.' })
  }
  const result = doctorEphemeralVmRecipe({
    repoPath,
    recipeId,
    recipes: hooks?.environmentRecipes ?? [],
    diagnostics: hooks?.environmentRecipeDiagnostics,
    localExecutionSupported: true
  })
  return {
    ...result,
    ok: parseCheck.status !== 'fail' && result.ok,
    checks: [parseCheck, ...result.checks]
  }
}

function readTextFile(path: string): string {
  return readFileSync(path, 'utf8')
}

type ProvisionStageTranscript = {
  exitCode: number | null
  signal: NodeJS.Signals | null
  stdout: string
  stderr: string
  parseError?: string
}

type ProvisionTranscript = {
  provision: ProvisionStageTranscript
  destroy?: ProvisionStageTranscript
}

type DoctorResult = EphemeralVmRecipeDoctorResult & {
  provisionTranscript?: ProvisionTranscript
}

const MAX_TRANSCRIPT_STREAM_CHARS = 16_000

// Keep setup context and final diagnostics while bounding and redacting each stream.
function capTranscriptStream(value: string): string {
  const redacted = redactEphemeralVmRecipeDiagnosticText(value)
  if (redacted.length <= MAX_TRANSCRIPT_STREAM_CHARS) {
    return redacted
  }
  const half = Math.floor(MAX_TRANSCRIPT_STREAM_CHARS / 2)
  const head = sliceAtCodeUnitLimit(redacted, half)
  const tail = sliceTailAtCodeUnitLimit(redacted, half)
  const omitted = redacted.length - head.length - tail.length
  return `${head}\n…[${omitted} chars omitted]…\n${tail}`
}

async function doctorRecipeWithProvision(
  repoPath: string,
  recipeId: string
): Promise<DoctorResult> {
  const baseline = doctorRecipe(repoPath, recipeId)
  if (!baseline.ok) {
    return {
      ...baseline,
      checks: [
        ...baseline.checks,
        {
          id: 'recipe.provision.skipped',
          status: 'fail',
          message: 'Provisioning was skipped because non-destructive doctor checks failed.',
          remediation: 'Fix the failing checks before running --provision again.'
        }
      ]
    }
  }

  const recipe = loadRecipe(repoPath, recipeId)
  if (!recipe) {
    return baseline
  }

  const start = await runEphemeralVmRecipeStart({ repoPath, recipe })
  if (!start.ok) {
    return {
      ...baseline,
      ok: false,
      checks: [
        ...baseline.checks,
        {
          id: 'recipe.provision',
          status: 'fail',
          message: start.error,
          remediation: buildProvisionFailureRemediation(start.stderr, start.stdout)
        }
      ],
      provisionTranscript: {
        provision: {
          exitCode: start.exitCode,
          signal: start.signal,
          stdout: capTranscriptStream(start.stdout),
          stderr: capTranscriptStream(start.stderr),
          parseError: start.error
        }
      }
    }
  }

  const connection = getEphemeralVmRecipeResultConnection(start.result)
  const checks: EphemeralVmRecipeDoctorCheck[] = [
    ...baseline.checks,
    {
      id: 'recipe.provision',
      status: 'pass',
      message: 'Recipe ran successfully and produced a valid VM recipe result.'
    },
    {
      id: 'recipe.result.project_root',
      status: 'pass',
      message: `Recipe returned projectRoot: ${connection.projectRoot}`
    }
  ]
  if (connection.type === 'ssh') {
    checks.push({
      id: 'recipe.result.ssh.unverified',
      status: 'warn',
      message:
        'Orca validated the recipe output without checking SSH access or the remote project directory.',
      remediation: 'Verify both before opening a workspace on the host.'
    })
  }
  for (const warning of getEphemeralVmRecipeResultWarnings(start.result)) {
    checks.push({
      id: warning.id,
      status: 'warn',
      message: warning.message,
      ...(warning.remediation ? { remediation: warning.remediation } : {})
    })
  }

  const cleanup = await runEphemeralVmRecipeCleanup({
    repoPath,
    recipe,
    context: start.context,
    recipeResult: start.result
  })
  if (cleanup.skipped) {
    checks.push({
      id: 'recipe.destroy.run',
      status: 'warn',
      message: 'Destroy was skipped because destroy is disabled or missing.',
      remediation: 'Destroy any provider resources created by the doctor run manually.'
    })
  } else if (cleanup.ok) {
    checks.push({
      id: 'recipe.destroy.run',
      status: 'pass',
      message: 'Destroy action ran successfully after provisioning.'
    })
  } else {
    checks.push({
      id: 'recipe.destroy.run',
      status: 'fail',
      message: cleanup.error ?? 'Destroy action failed after provisioning.',
      remediation: 'Destroy provider resources manually, then fix the destroy action.'
    })
  }

  // Retain both stages for diagnosis even when creation succeeds and teardown fails.
  const provisionTranscript: ProvisionTranscript = {
    provision: {
      exitCode: 0,
      signal: null,
      stdout: capTranscriptStream(start.stdout),
      stderr: capTranscriptStream(start.stderr)
    },
    ...(cleanup.skipped
      ? {}
      : {
          destroy: {
            exitCode: cleanup.exitCode,
            signal: cleanup.signal,
            stdout: capTranscriptStream(cleanup.stdout),
            stderr: capTranscriptStream(cleanup.stderr)
          }
        })
  }

  return {
    ...baseline,
    ok: checks.every((check) => check.status !== 'fail'),
    checks,
    provisionTranscript
  }
}

function buildProvisionFailureRemediation(stderr: string, stdout: string): string {
  const redactedStderr = redactEphemeralVmRecipeDiagnosticText(stderr).trim()
  const redactedStdout = redactEphemeralVmRecipeDiagnosticText(stdout).trim()
  const detail = redactedStderr || redactedStdout
  return detail
    ? `Check recipe output. Last captured output: ${sliceTailAtCodeUnitLimit(detail, 500)}`
    : 'Check recipe stderr and ensure stdout contains the VM recipe result JSON.'
}

function loadRecipe(repoPath: string, recipeId: string): OrcaVmRecipe | null {
  const hooks = parseOrcaYaml(readTextFile(join(repoPath, 'orca.yaml')))
  return hooks?.environmentRecipes?.find((entry) => entry.id === recipeId) ?? null
}

function formatDoctorResult(result: DoctorResult): string {
  const lines = [
    `recipe: ${result.recipeId}`,
    `repoPath: ${result.repoPath}`,
    `ok: ${result.ok}`,
    ...result.checks.map((check) => {
      const suffix = check.remediation ? `\n  next: ${check.remediation}` : ''
      return `${check.status.toUpperCase()} ${check.id}: ${check.message}${suffix}`
    })
  ]
  if (result.provisionTranscript) {
    lines.push(...formatTranscriptStage('create', result.provisionTranscript.provision))
    if (result.provisionTranscript.destroy) {
      lines.push(...formatTranscriptStage('destroy', result.provisionTranscript.destroy))
    }
  }
  return lines.join('\n')
}

function formatTranscriptStage(label: string, stage: ProvisionStageTranscript): string[] {
  const out = [`--- ${label} (exit ${stage.exitCode ?? stage.signal ?? 'unknown'}) ---`]
  if (stage.parseError) {
    out.push(`parseError: ${stage.parseError}`)
  }
  if (stage.stdout.trim()) {
    out.push(`stdout:\n${stage.stdout}`)
  }
  if (stage.stderr.trim()) {
    out.push(`stderr:\n${stage.stderr}`)
  }
  return out
}

function getStringFlag(flags: Map<string, string | boolean>, name: string): string | null {
  const value = flags.get(name)
  return typeof value === 'string' && value.length > 0 ? value : null
}

import type { Project } from '../../../shared/project/project-types'
import { runProcess } from '@orca/process-host'
import {
  isProtonPassReference,
  type ProjectSecretReadinessResult
} from '../../../shared/project/secrets/project-secret-types'

type FieldResult = { value: string } | { error: string }

export function captureProtonPassAccess(getProject: () => Project | undefined) {
  const revision = getProject()?.configUpdatedAt
  const enabled = () => {
    const project = getProject()
    return (
      project?.config?.secretConnectors?.protonPass?.enabled === true &&
      project.configUpdatedAt === revision
    )
  }
  return { revision, enabled }
}

export async function resolveProtonPassBatch(
  queries: readonly { name: string; reference: string }[],
  enabled: () => boolean,
  signal?: AbortSignal
): Promise<{ resolved: Map<string, string>; errors: Map<string, string> }> {
  const resolved = new Map<string, string>()
  const errors = new Map<string, string>()
  const fields = new Map<string, FieldResult>()
  for (const { name, reference } of queries) {
    if (signal?.aborted || !enabled()) {
      break
    }
    const field = fields.get(reference) ?? (await readProtonPassField(reference, signal))
    fields.set(reference, field)
    if ('error' in field) {
      errors.set(name, field.error)
    } else {
      resolved.set(name, field.value)
    }
  }
  return { resolved, errors }
}

export function withholdProtonPassFields(result: ProjectSecretReadinessResult): void {
  for (const entry of result.entries) {
    if (entry.providerKind !== 'proton-pass' || entry.status === 'ref-rejected') {
      continue
    }
    delete result.resolvedEnv[entry.name]
    entry.status = 'resolution-failed'
    entry.error = 'Project settings or bindings changed. Retry the Proton Pass lookup.'
    if (entry.required) {
      result.ready = false
    }
  }
}

export async function readProtonPassField(
  reference: string,
  signal?: AbortSignal
): Promise<FieldResult> {
  if (!isProtonPassReference(reference)) {
    return { error: 'Expected a pass://vault/item/field reference' }
  }
  try {
    const result = await runProcess({
      program: 'pass-cli',
      args: ['item', 'view', reference],
      signal,
      timeoutMs: 20_000
    })
    if (result.timedOut) {
      return { error: 'Proton Pass timed out. Check the CLI session on this host.' }
    }
    if (
      result.code !== 0 ||
      result.stdoutTruncated ||
      !result.stdout.endsWith('\n') ||
      result.stdout.includes('\0')
    ) {
      return {
        error:
          'Could not read the Proton Pass field. Check the reference and sign in or unlock pass-cli on this host.'
      }
    }
    // pass-cli prints one LF after the field, including on Windows.
    return { value: result.stdout.slice(0, -1) }
  } catch {
    return {
      error:
        'Could not run Proton Pass CLI. Check that pass-cli is installed on this host and on PATH.'
    }
  }
}

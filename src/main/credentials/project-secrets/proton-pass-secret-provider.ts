import { runProcess } from '@orca/process-host'
import { isProtonPassReference } from '../../../shared/project/secrets/project-secret-types'

type FieldResult = { value: string } | { error: string }

export async function resolveProtonPassBatch(
  queries: readonly { name: string; reference: string }[],
  enabled?: () => boolean
): Promise<{ resolved: Map<string, string>; errors: Map<string, string> }> {
  const resolved = new Map<string, string>()
  const errors = new Map<string, string>()
  const fields = new Map<string, FieldResult>()
  for (const { name, reference } of queries) {
    if (enabled && !enabled()) {
      break
    }
    const field = fields.get(reference) ?? (await readProtonPassField(reference))
    fields.set(reference, field)
    if ('error' in field) {
      errors.set(name, field.error)
    } else {
      resolved.set(name, field.value)
    }
  }
  if (enabled && !enabled()) {
    resolved.clear()
    for (const { name } of queries) {
      errors.set(name, 'Proton Pass is disconnected for this project')
    }
  }
  return { resolved, errors }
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

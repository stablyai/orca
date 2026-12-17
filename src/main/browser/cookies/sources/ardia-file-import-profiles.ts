import { runProcess } from '@orca/process-host'
import { homedir } from 'node:os'
import { join } from 'node:path'

type ArdiaProfile = { id: string; name: string }

function isArdiaProfile(value: unknown): value is ArdiaProfile {
  return (
    typeof value === 'object' &&
    value !== null &&
    'id' in value &&
    typeof value.id === 'string' &&
    value.id.length > 0 &&
    'name' in value &&
    typeof value.name === 'string' &&
    value.name.trim().length > 0
  )
}

export async function listArdiaFileImportProfiles(): Promise<ArdiaProfile[]> {
  if (process.platform !== 'darwin') {
    return []
  }
  const program = join(
    homedir(),
    'Library',
    'Application Support',
    'Ardia',
    'ProgramsV3',
    'cli',
    'current',
    'bin',
    'ardia'
  )
  try {
    const result = await runProcess({
      program,
      args: ['call', 'profiles.list', '--json', '--timeout', '1'],
      timeoutMs: 1500,
      maxOutputBytes: 1024 * 1024,
      killOnOutputLimit: true
    })
    if (result.code !== 0 || result.timedOut || result.outputTruncated) {
      return []
    }
    const profiles: unknown = JSON.parse(result.stdout)
    return Array.isArray(profiles)
      ? profiles.filter(isArdiaProfile).map(({ id, name }) => ({ id, name }))
      : []
  } catch {
    return []
  }
}

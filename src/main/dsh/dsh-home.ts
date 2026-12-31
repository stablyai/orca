import { homedir } from 'node:os'
import { join } from 'node:path'

export function getDshHome(): string {
  return process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
}

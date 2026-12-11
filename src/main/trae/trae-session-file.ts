import { join } from 'node:path'
import { resolveTraeCliHome } from './trae-cli-home'

export function traeSessionDirs(): string[] {
  return [join(resolveTraeCliHome(), 'sessions')]
}

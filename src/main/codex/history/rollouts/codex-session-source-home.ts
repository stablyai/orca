import { homedir } from 'node:os'
import { withoutPastedWindowsPathWrapping } from '#shared/file-access/typed-wsl-host-path'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { expandLeadingHomePath } from '../../../filesystem/home-path-expansion'

// History source overrides do not select auth, config or hook homes.

export function resolveHostCodexSessionSourceHome(
  settings: Pick<GlobalSettings, 'codexSessionSourceHome'>
): string | undefined {
  const home = normalizeSourceHome(settings.codexSessionSourceHome?.host)
  // People type the folder as `~/...`; every host reader resolves it through here.
  return home && expandLeadingHomePath(home, homedir())
}

function normalizeSourceHome(value: string | undefined): string | undefined {
  // Pasted "Copy as path" quotes would make the path read as relative.
  const trimmed = value && withoutPastedWindowsPathWrapping(value).trim()
  return trimmed ? trimmed : undefined
}

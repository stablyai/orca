import { realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'
import { vi } from 'vitest'
import { readAgentAccessFile } from './agent-access-settings-reader'
import type * as Reader from './agent-access-settings-reader'
import * as managed from '../../claude/configuration/claude-managed-settings-file'
import * as platform from './claude-platform-managed-settings'
import * as codex from './codex-system-config-path'

/** Keep real fixture files while hiding machine and ancestor settings outside the fixture. */
export async function isolateAccessSettings(
  root: string,
  systemCodexConfig: string | null = null
): Promise<void> {
  const actual = await vi.importActual<typeof Reader>('./agent-access-settings-reader')
  vi.spyOn(platform, 'claudePlatformManagedSettings').mockResolvedValue([])
  vi.spyOn(codex, 'codexSystemConfigPath').mockResolvedValue('/etc/codex/config.toml')
  vi.spyOn(managed, 'claudeManagedSettingsFile').mockReturnValue(
    join(root, 'managed-settings.json')
  )
  const canonicalRoot = await realpath(root)
  const inside = (base: string, file: string) => {
    const tail = relative(base, file)
    return tail !== '..' && !tail.startsWith(`..${sep}`) && !isAbsolute(tail)
  }
  const outside = () => Object.assign(new Error('outside test settings'), { code: 'ENOENT' })
  vi.mocked(readAgentAccessFile).mockImplementation(async (file) => {
    if (file === '/etc/codex/config.toml') {
      if (systemCodexConfig === null) {
        throw outside()
      }
      return systemCodexConfig
    }
    if (![root, canonicalRoot].some((base) => inside(base, file))) {
      throw outside()
    }
    const canonicalFile = await realpath(file)
    if (!inside(canonicalRoot, canonicalFile)) {
      throw outside()
    }
    return actual.readAgentAccessFile(canonicalFile)
  })
}

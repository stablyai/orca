import { homedir } from 'node:os'
import { join } from 'node:path'
import { ClaudeHookService } from '../claude/hook-service'
import { OPENCLAUDE_HOOK_SETTINGS } from '../claude/hooks/hook-settings'
import { resolveHomeDirOverride } from '../../shared/file-access/home-path-expansion'

export const openClaudeHookService = new ClaudeHookService({
  agent: 'openclaude',
  displayName: 'OpenClaude',
  settings: {
    ...OPENCLAUDE_HOOK_SETTINGS,
    // OpenClaude keeps settings.json, hooks included, in OPENCLAUDE_CONFIG_DIR when it is set.
    defaultConfigDir: () =>
      resolveHomeDirOverride(process.env.OPENCLAUDE_CONFIG_DIR, homedir()) ??
      join(homedir(), '.openclaude')
  }
})

import { access, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, posix, resolve, win32 } from 'node:path'
import { parseWslUncPath } from '../../../shared/file-access/wsl-paths'
import type { ClaudeRuntimeAuthPreparation } from '../../claude-accounts/runtime-auth/runtime-auth-types'
import {
  toClaudeTrustKey,
  type ClaudeTrustConfigTarget,
  type ClaudeTrustPathStyle
} from './claude-folder-trust-file'

type ClaudeConfigEnv = {
  CLAUDE_CONFIG_DIR?: string
  CLAUDE_CODE_CUSTOM_OAUTH_URL?: string
}

export async function resolveClaudeGlobalConfigFileAsync(args: {
  env: ClaudeConfigEnv
  homeDir: string
  style: ClaudeTrustPathStyle
}): Promise<string> {
  const pathJoin = args.style === 'win32' ? win32.join : posix.join
  const legacyDir = (args.env.CLAUDE_CONFIG_DIR ?? pathJoin(args.homeDir, '.claude')).normalize(
    'NFC'
  )
  const legacyFile = pathJoin(legacyDir, '.config.json')
  const hasLegacy = await access(legacyFile).then(
    () => true,
    () => false
  )
  if (hasLegacy) {
    return legacyFile
  }
  const suffix = args.env.CLAUDE_CODE_CUSTOM_OAUTH_URL ? '-custom-oauth' : ''
  return pathJoin(args.env.CLAUDE_CONFIG_DIR || args.homeDir, `.claude${suffix}.json`)
}

export async function resolveLocalClaudeTrustConfigAsync(args: {
  workspacePath: string
  env: Record<string, string | undefined>
  claudeAuth: ClaudeRuntimeAuthPreparation | null
  wslDistro: string | null
}): Promise<ClaudeTrustConfigTarget | null> {
  const { claudeAuth } = args
  if (claudeAuth?.runtime === 'wsl' || args.wslDistro || parseWslUncPath(args.workspacePath)) {
    if (
      claudeAuth?.runtime !== 'wsl' ||
      !claudeAuth.wslLinuxConfigDir ||
      !parseWslUncPath(args.workspacePath)
    ) {
      return null
    }
    const legacyFile = join(claudeAuth.configDir, '.config.json')
    const hasLegacy = await access(legacyFile).then(
      () => true,
      () => false
    )
    return {
      configFile: hasLegacy
        ? legacyFile
        : claudeAuth.envPatch.CLAUDE_CONFIG_DIR
          ? join(claudeAuth.configDir, '.claude.json')
          : join(dirname(claudeAuth.configDir), '.claude.json'),
      keyStyle: 'posix',
      toClaudePath: (hostPath) => parseWslUncPath(hostPath)?.linuxPath ?? null
    }
  }
  const style = process.platform === 'win32' ? 'win32' : 'posix'
  const homeDir = (style === 'win32' ? args.env.USERPROFILE : args.env.HOME) || homedir()
  return {
    configFile: await resolveClaudeGlobalConfigFileAsync({
      env: args.env,
      homeDir,
      style
    }),
    keyStyle: style
  }
}

/** `claudeTrustKeysForHostPath` without blocking: the resolved and real forms of the path. */
export async function claudeTrustKeysForHostPathAsync(
  workspacePath: string,
  keyStyle: ClaudeTrustPathStyle
): Promise<string[]> {
  const real = await realpath(workspacePath).catch(() => null)
  const forms = [resolve(workspacePath), ...(real ? [real] : [])]
  return [...new Set(forms.map((form) => toClaudeTrustKey(form, keyStyle)))]
}

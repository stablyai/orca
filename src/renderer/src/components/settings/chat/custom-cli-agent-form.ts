import {
  formatCustomAcpArgsText,
  formatCustomAcpEnvText,
  isReservedCustomAcpAgentId,
  isValidCustomAcpAgentId,
  parseCustomAcpArgsText,
  parseCustomAcpEnvText
} from '#shared/acp/custom-acp-agents'
import { isValidCustomAcpHttpsUrl } from '#shared/acp/custom-acp-agent-icon'
import {
  customCliAgentConfigSchema,
  type CustomCliAgentConfig,
  type CustomCliHookPreset,
  type CustomCliPromptInjectionMode
} from '#shared/agent-launch/custom-cli-agents'
import { withoutPastedWindowsPathWrapping } from '#shared/file-access/typed-wsl-host-path'
import type { Translate } from '@/i18n/use-translate'

export type CustomCliAgentFormState = {
  name: string
  id: string
  idTouched: boolean
  command: string
  argsText: string
  envText: string
  detectCmd: string
  expectedProcess: string
  promptInjectionMode: CustomCliPromptInjectionMode
  promptFlag: string
  hookPreset: CustomCliHookPreset
  iconUrl: string
}

type BuiltInCliProfilePreset = {
  key: string
  label: string
  name: string
  command: string
  argsText: string
  envText: string
  promptInjectionMode: CustomCliPromptInjectionMode
  promptFlag: string
  hookPreset: CustomCliHookPreset
}

export function getBuiltInCliProfilePresets(t: Translate): readonly BuiltInCliProfilePreset[] {
  return [
    {
      key: 'claude-profile',
      label: t('settings.chat.customCli.presetClaude', 'Claude Code profile'),
      name: 'Claude Code (Work)',
      command: 'claude',
      argsText: '',
      envText: 'CLAUDE_CONFIG_DIR=~/.claude-work',
      promptInjectionMode: 'argv',
      promptFlag: '',
      hookPreset: 'claude-hooks'
    },
    {
      key: 'codex-profile',
      label: t('settings.chat.customCli.presetCodex', 'Codex profile'),
      name: 'Codex (Work)',
      command: 'codex',
      argsText: '',
      envText: 'CODEX_HOME=~/.codex-work',
      promptInjectionMode: 'argv',
      promptFlag: '',
      hookPreset: 'none'
    },
    {
      key: 'pi-compatible',
      label: t('settings.chat.customCli.presetPi', 'Pi-compatible CLI (e.g. gentle-shell)'),
      name: 'Gentle Shell',
      command: 'gentle-shell',
      argsText: '',
      envText: 'PI_CODING_AGENT_DIR=~/.gentle-shell',
      promptInjectionMode: 'stdin-after-start',
      promptFlag: '',
      hookPreset: 'pi-extension'
    },
    {
      key: 'openhands',
      label: t('settings.chat.customCli.presetOpenHands', 'OpenHands CLI'),
      name: 'OpenHands',
      command: 'openhands',
      argsText: '',
      envText: '',
      promptInjectionMode: 'flag-prompt',
      promptFlag: '-t',
      hookPreset: 'none'
    }
  ]
}

export function initialCustomCliAgentFormState(
  initial?: CustomCliAgentConfig | null
): CustomCliAgentFormState {
  if (!initial) {
    return {
      name: '',
      id: '',
      idTouched: false,
      command: '',
      argsText: '',
      envText: '',
      detectCmd: '',
      expectedProcess: '',
      promptInjectionMode: 'stdin-after-start',
      promptFlag: '-p',
      hookPreset: 'none',
      iconUrl: ''
    }
  }
  return {
    name: initial.name,
    id: initial.id,
    idTouched: true,
    command: initial.command,
    argsText: formatCustomAcpArgsText(initial.args),
    envText: formatCustomAcpEnvText(initial.env),
    detectCmd: initial.detectCmd ?? '',
    expectedProcess: initial.expectedProcess ?? '',
    promptInjectionMode: initial.promptInjectionMode ?? 'stdin-after-start',
    promptFlag: initial.promptFlag ?? '-p',
    hookPreset: initial.hookPreset ?? 'none',
    iconUrl: initial.iconUrl && !initial.iconUrl.startsWith('data:') ? initial.iconUrl : ''
  }
}

export function hasCustomCliAdvancedFields(initial?: CustomCliAgentConfig | null): boolean {
  return Boolean(
    initial?.detectCmd ||
    initial?.expectedProcess ||
    (initial?.promptInjectionMode && initial.promptInjectionMode !== 'stdin-after-start') ||
    (initial?.hookPreset && initial.hookPreset !== 'none') ||
    (initial?.iconUrl && !initial.iconUrl.startsWith('data:'))
  )
}

export function parseCustomCliAgentForm(
  form: CustomCliAgentFormState,
  derivedId: string,
  otherIds: readonly string[],
  t: Translate,
  platform: NodeJS.Platform,
  initial?: CustomCliAgentConfig | null
): { ok: true; data: CustomCliAgentConfig } | { ok: false; error: string } {
  const name = form.name.trim()
  const id = derivedId
  const command = form.command.trim()
  if (!name) {
    return {
      ok: false,
      error: t('settings.chat.customAcp.errorName', 'Enter a display name for this agent.')
    }
  }
  if (!id) {
    return {
      ok: false,
      error: t('settings.chat.customAcp.errorIdRequired', 'Enter an identifier for this agent.')
    }
  }
  if (isReservedCustomAcpAgentId(id)) {
    return {
      ok: false,
      error: t(
        'settings.chat.customAcp.errorIdReserved',
        '“{{id}}” is reserved for a built-in agent. Choose another id.',
        { id }
      )
    }
  }
  if (!isValidCustomAcpAgentId(id)) {
    return {
      ok: false,
      error: t(
        'settings.chat.customAcp.errorIdFormat',
        'Id must start with a letter and use only letters, digits, hyphens, or underscores.'
      )
    }
  }
  if (otherIds.includes(id)) {
    return {
      ok: false,
      error: t(
        'settings.chat.customAcp.errorIdDuplicate',
        'An agent with id “{{id}}” already exists.',
        { id }
      )
    }
  }
  if (!command) {
    return {
      ok: false,
      error: t('settings.chat.customAcp.errorCommand', 'Enter the executable or path to launch.')
    }
  }
  const { env, invalidLines } = parseCustomAcpEnvText(form.envText)
  if (invalidLines.length > 0) {
    return {
      ok: false,
      error: t(
        'settings.chat.customAcp.errorEnv',
        'Invalid environment variable line: {{line}}. Use KEY=value.',
        { line: invalidLines[0] }
      )
    }
  }
  const iconUrlInput = form.iconUrl.trim()
  if (iconUrlInput && !isValidCustomAcpHttpsUrl(iconUrlInput)) {
    return {
      ok: false,
      error: t('settings.chat.customAcp.errorIconUrl', 'Icon URL must be a valid https:// URL.')
    }
  }
  const preserveDataIcon = !iconUrlInput && initial?.iconUrl?.startsWith('data:')
  const effectiveIconUrl = iconUrlInput || (preserveDataIcon ? initial?.iconUrl : undefined)
  const effectiveIconMonochrome =
    effectiveIconUrl && effectiveIconUrl === initial?.iconUrl ? initial.iconMonochrome : undefined
  // Not in the schema: cleaned on load, a saved agent could take over the process another one is known by.
  const detectCmd = withoutPastedWindowsPathWrapping(form.detectCmd).trim()
  const expectedProcess = withoutPastedWindowsPathWrapping(form.expectedProcess).trim()
  const parsed = customCliAgentConfigSchema.safeParse({
    id,
    name,
    command,
    args: parseCustomAcpArgsText(form.argsText, platform),
    ...(detectCmd ? { detectCmd } : {}),
    ...(expectedProcess ? { expectedProcess } : {}),
    ...(Object.keys(env).length > 0 ? { env } : {}),
    ...(form.promptInjectionMode !== 'stdin-after-start'
      ? { promptInjectionMode: form.promptInjectionMode }
      : {}),
    ...(form.promptInjectionMode === 'flag-prompt' && form.promptFlag.trim()
      ? { promptFlag: form.promptFlag.trim() }
      : {}),
    ...(form.hookPreset !== 'none' ? { hookPreset: form.hookPreset } : {}),
    ...(effectiveIconUrl ? { iconUrl: effectiveIconUrl } : {}),
    ...(effectiveIconUrl && effectiveIconMonochrome ? { iconMonochrome: true } : {})
  })
  if (!parsed.success) {
    return {
      ok: false,
      error:
        parsed.error.issues[0]?.message ??
        t('settings.chat.customCli.errorInvalid', 'Invalid custom CLI agent configuration.')
    }
  }
  return { ok: true, data: parsed.data }
}

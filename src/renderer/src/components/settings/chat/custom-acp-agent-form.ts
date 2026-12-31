import {
  customAcpAgentConfigSchema,
  formatCustomAcpArgsText,
  formatCustomAcpEnvText,
  isReservedCustomAcpAgentId,
  isValidCustomAcpAgentId,
  parseCustomAcpArgsText,
  parseCustomAcpEnvText,
  type CustomAcpAgentConfig,
  type CustomAcpAgentPermissionModes
} from '#shared/acp/custom-acp-agents'
import { isValidCustomAcpHttpsUrl } from '#shared/acp/custom-acp-agent-icon'
import { withoutPastedWindowsPathWrapping } from '#shared/file-access/typed-wsl-host-path'
import type { Translate } from '@/i18n/use-translate'

export type CustomAcpAgentFormState = {
  name: string
  id: string
  idTouched: boolean
  command: string
  argsText: string
  envText: string
  iconUrl: string
  fullAccessArgsText: string
  loginCommandText: string
  modeAsk: string
  modeAcceptEdits: string
  modeAuto: string
  modeFullAccess: string
}

export function initialCustomAcpAgentFormState(
  initial?: CustomAcpAgentConfig | null
): CustomAcpAgentFormState {
  if (!initial) {
    return {
      name: '',
      id: '',
      idTouched: false,
      command: '',
      argsText: '',
      envText: '',
      iconUrl: '',
      fullAccessArgsText: '',
      loginCommandText: '',
      modeAsk: '',
      modeAcceptEdits: '',
      modeAuto: '',
      modeFullAccess: ''
    }
  }
  const editableIconUrl =
    initial.iconUrl &&
    !initial.iconUrl.startsWith('data:') &&
    initial.iconUrl !== initial.registry?.icon
      ? initial.iconUrl
      : ''
  return {
    name: initial.name,
    id: initial.id,
    idTouched: true,
    command: initial.command,
    argsText: formatCustomAcpArgsText(initial.args),
    envText: formatCustomAcpEnvText(initial.env),
    iconUrl: editableIconUrl,
    fullAccessArgsText: formatCustomAcpArgsText(initial.fullAccessArgs ?? []),
    loginCommandText: formatCustomAcpArgsText(initial.loginCommand ?? []),
    modeAsk: initial.permissionModes?.ask ?? '',
    modeAcceptEdits: initial.permissionModes?.['accept-edits'] ?? '',
    modeAuto: initial.permissionModes?.auto ?? '',
    modeFullAccess: initial.permissionModes?.['full-access'] ?? ''
  }
}

export function hasCustomAcpAdvancedFields(initial?: CustomAcpAgentConfig | null): boolean {
  const hasCustomIconUrl = Boolean(
    initial?.iconUrl &&
    !initial.iconUrl.startsWith('data:') &&
    initial.iconUrl !== initial.registry?.icon
  )
  return Boolean(
    hasCustomIconUrl ||
    initial?.fullAccessArgs?.length ||
    initial?.permissionModes ||
    initial?.loginCommand?.length
  )
}

function parseCustomAcpPermissionModes(
  form: CustomAcpAgentFormState,
  t: Translate
): { ok: true; value: CustomAcpAgentPermissionModes | undefined } | { ok: false; error: string } {
  const ask = form.modeAsk.trim()
  const acceptEdits = form.modeAcceptEdits.trim()
  const auto = form.modeAuto.trim()
  const fullAccess = form.modeFullAccess.trim()
  if (!ask && !acceptEdits && !auto && !fullAccess) {
    return { ok: true, value: undefined }
  }
  if (!ask) {
    return {
      ok: false,
      error: t(
        'settings.chat.customAcp.errorModeAskRequired',
        'Set the Ask mode id when defining agent permission modes.'
      )
    }
  }
  return {
    ok: true,
    value: {
      ask,
      ...(acceptEdits ? { 'accept-edits': acceptEdits } : {}),
      ...(auto ? { auto } : {}),
      ...(fullAccess ? { 'full-access': fullAccess } : {})
    }
  }
}

export function parseCustomAcpAgentForm(
  form: CustomAcpAgentFormState,
  derivedId: string,
  otherIds: readonly string[],
  t: Translate,
  platform: NodeJS.Platform,
  initial?: CustomAcpAgentConfig | null
): { ok: true; data: CustomAcpAgentConfig } | { ok: false; error: string } {
  const name = form.name.trim()
  const id = derivedId
  // Compared with the saved command below, so read it the way the schema saves it.
  const command = withoutPastedWindowsPathWrapping(form.command).trim()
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

  const parsedModes = parseCustomAcpPermissionModes(form, t)
  if (!parsedModes.ok) {
    return parsedModes
  }
  const permissionModes = parsedModes.value

  const iconUrlInput = form.iconUrl.trim()
  if (iconUrlInput && !isValidCustomAcpHttpsUrl(iconUrlInput)) {
    return {
      ok: false,
      error: t('settings.chat.customAcp.errorIconUrl', 'Icon URL must be a valid https:// URL.')
    }
  }

  const fullAccessArgs = parseCustomAcpArgsText(form.fullAccessArgsText, platform)
  const loginCommand = parseCustomAcpArgsText(form.loginCommandText, platform)
  const args = parseCustomAcpArgsText(form.argsText, platform)
  const keepRegistry =
    initial?.registry &&
    initial.command === command &&
    JSON.stringify(initial.args) === JSON.stringify(args)
  const reg = keepRegistry ? initial?.registry : undefined
  const registry = reg && {
    id: reg.id,
    version: reg.version,
    distribution: reg.distribution,
    ...(reg.icon !== undefined ? { icon: reg.icon } : {})
  }
  const preserveEmbeddedIcon =
    !iconUrlInput &&
    initial?.iconUrl &&
    (initial.iconUrl.startsWith('data:') || initial.iconUrl === initial.registry?.icon)
  const effectiveIconUrl = iconUrlInput || (preserveEmbeddedIcon ? initial.iconUrl : undefined)
  const effectiveIconMonochrome =
    effectiveIconUrl && effectiveIconUrl === initial?.iconUrl ? initial.iconMonochrome : undefined
  const parsed = customAcpAgentConfigSchema.safeParse({
    id,
    name,
    command,
    args,
    ...(Object.keys(env).length > 0 ? { env } : {}),
    ...(fullAccessArgs.length > 0 ? { fullAccessArgs } : {}),
    ...(permissionModes ? { permissionModes } : {}),
    ...(loginCommand.length > 0 ? { loginCommand } : {}),
    ...(effectiveIconUrl ? { iconUrl: effectiveIconUrl } : {}),
    ...(effectiveIconUrl && effectiveIconMonochrome ? { iconMonochrome: true } : {}),
    ...(registry ? { registry } : {})
  })
  if (!parsed.success) {
    return {
      ok: false,
      error:
        parsed.error.issues[0]?.message ??
        t('settings.chat.customAcp.errorInvalid', 'Invalid custom ACP agent configuration.')
    }
  }
  return { ok: true, data: parsed.data }
}

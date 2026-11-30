const MAX_ENDPOINT_LENGTH = 8 * 1024

export type ExternalAgentServerSettings = {
  /** Native Codex Chat's existing Unix socket on this host. */
  codexExternalAppServerSocket?: string | null
  /** Existing OpenCode server URL for native Chat on this host. Credentials come from the host. */
  openCodeExternalServerUrl?: string | null
}

export type ExternalAgentServerSettingsMutation =
  | { type: 'codex-external-app-server'; value: string | null }
  | { type: 'opencode-external-server'; value: string | null }
  | {
      type: 'seed-external-agent-servers'
      codexExternalAppServerSocket?: string
      openCodeExternalServerUrl?: string
      previousOpenCodeExternalServerUrl?: string
    }

export function isCodexExternalAppServerSocket(value: unknown): value is string {
  const prefix = 'unix:///'
  return (
    typeof value === 'string' &&
    value.length <= MAX_ENDPOINT_LENGTH &&
    (value === 'unix://' ||
      (value.startsWith(prefix) &&
        value.length > prefix.length &&
        !value.includes('\0') &&
        !/[\r\n?#]/.test(value)))
  )
}

export function isOpenCodeExternalServerUrl(value: unknown): value is string {
  if (
    typeof value !== 'string' ||
    value.length > MAX_ENDPOINT_LENGTH ||
    [...value].some((character) => character.charCodeAt(0) <= 0x20) ||
    /[\s\\?#]/.test(value) ||
    !/^https?:\/\/[^/@]+(?:\/|$)/i.test(value)
  ) {
    return false
  }
  try {
    const url = new URL(value)
    return url.hostname !== '' && !url.username && !url.password
  } catch {
    return false
  }
}

export function projectExternalAgentServerSettings(
  settings: ExternalAgentServerSettings
): ExternalAgentServerSettings {
  const { codexExternalAppServerSocket, openCodeExternalServerUrl } = settings
  return {
    codexExternalAppServerSocket: isCodexExternalAppServerSocket(codexExternalAppServerSocket)
      ? codexExternalAppServerSocket
      : null,
    openCodeExternalServerUrl: isOpenCodeExternalServerUrl(openCodeExternalServerUrl)
      ? openCodeExternalServerUrl
      : null
  }
}

export function externalAgentServerSettingsUpdates(
  settings: ExternalAgentServerSettings,
  mutation: ExternalAgentServerSettingsMutation
): ExternalAgentServerSettings {
  switch (mutation.type) {
    case 'seed-external-agent-servers': {
      const { codexExternalAppServerSocket, openCodeExternalServerUrl } = mutation
      const replaceOpenCode =
        settings.openCodeExternalServerUrl === undefined ||
        settings.openCodeExternalServerUrl === mutation.previousOpenCodeExternalServerUrl
      return {
        ...(settings.codexExternalAppServerSocket === undefined &&
        isCodexExternalAppServerSocket(codexExternalAppServerSocket)
          ? { codexExternalAppServerSocket }
          : {}),
        ...(replaceOpenCode &&
        isOpenCodeExternalServerUrl(openCodeExternalServerUrl) &&
        openCodeExternalServerUrl !== settings.openCodeExternalServerUrl
          ? { openCodeExternalServerUrl }
          : {})
      }
    }
    case 'codex-external-app-server':
      return { codexExternalAppServerSocket: mutation.value }
    case 'opencode-external-server':
      return { openCodeExternalServerUrl: mutation.value }
  }
}

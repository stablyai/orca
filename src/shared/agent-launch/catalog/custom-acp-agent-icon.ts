export type CustomAcpAgentIconSettings = {
  /** The Custom ACP agent's icon as an image data URL; absent shows the generic agent glyph. */
  customAcpAgentIcon?: string
}

export const CUSTOM_ACP_AGENT_ICON_MAX_BYTES = 256 * 1024

export const CUSTOM_ACP_AGENT_ICON_MIME_TYPES: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp'
}

export const CUSTOM_ACP_AGENT_ICON_PICK_FAILURE_COPY = {
  unsupported: 'Agent icons must be PNG, JPEG, SVG or WebP files.',
  tooLarge: 'Agent icon image must be 256KB or smaller.'
} as const

export type CustomAcpAgentIconPickFailureCode = keyof typeof CUSTOM_ACP_AGENT_ICON_PICK_FAILURE_COPY

export type CustomAcpAgentIconPickResult =
  | { dataUrl: string; fileName: string }
  | { ok: false; error: string; errorCode: CustomAcpAgentIconPickFailureCode }
  | null

/** The saved icon, only when it is an image data URL, so settings can never point it elsewhere. */
export function customAcpAgentIconSrc(
  settings: CustomAcpAgentIconSettings | null | undefined
): string | null {
  const icon = settings?.customAcpAgentIcon
  return icon?.startsWith('data:image/') ? icon : null
}

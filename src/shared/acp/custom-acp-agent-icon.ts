export const CUSTOM_ACP_ICON_HTTPS_MAX_LENGTH = 1024
export const CUSTOM_ACP_ICON_DATA_URL_MAX_LENGTH = 48 * 1024
export const CUSTOM_ACP_ICON_SVG_DATA_PREFIX = 'data:image/svg+xml;base64,'

const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/

export type CustomAcpAgentIcon = {
  url: string
  monochrome: boolean
}

export function isValidCustomAcpHttpsUrl(value: string): boolean {
  if (value.length === 0 || value.length > CUSTOM_ACP_ICON_HTTPS_MAX_LENGTH) {
    return false
  }
  try {
    return new URL(value).protocol === 'https:'
  } catch {
    return false
  }
}

export function isValidCustomAcpSvgDataUrl(value: string): boolean {
  if (
    !value.startsWith(CUSTOM_ACP_ICON_SVG_DATA_PREFIX) ||
    value.length > CUSTOM_ACP_ICON_DATA_URL_MAX_LENGTH
  ) {
    return false
  }
  const payload = value.slice(CUSTOM_ACP_ICON_SVG_DATA_PREFIX.length)
  return payload.length > 0 && payload.length % 4 === 0 && BASE64_PATTERN.test(payload)
}

export function isValidCustomAcpIconUrl(value: string): boolean {
  return isValidCustomAcpHttpsUrl(value) || isValidCustomAcpSvgDataUrl(value)
}

/** Resolves an agent's effective icon metadata, falling back to legacy registry.icon entries. */
export function customAcpAgentIcon(
  config:
    | {
        iconUrl?: string
        iconMonochrome?: boolean
        registry?: { icon?: string }
      }
    | null
    | undefined
): CustomAcpAgentIcon | null {
  if (config?.iconUrl && isValidCustomAcpIconUrl(config.iconUrl)) {
    return { url: config.iconUrl, monochrome: config.iconMonochrome === true }
  }
  if (config?.registry?.icon && isValidCustomAcpHttpsUrl(config.registry.icon)) {
    return { url: config.registry.icon, monochrome: true }
  }
  return null
}

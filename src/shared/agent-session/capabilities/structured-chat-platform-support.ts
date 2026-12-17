export function structuredChatUnavailableOnPlatform(
  agent: string,
  platform: string | null | undefined
): boolean {
  return agent === 'freehand' && platform === 'win32'
}

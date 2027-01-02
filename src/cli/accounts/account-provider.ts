export function normalizeAccountProvider(value: string): string {
  return value === 'mistral' ? 'mistral-vibe' : value
}

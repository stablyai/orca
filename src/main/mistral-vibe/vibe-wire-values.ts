export type VibeObject = Record<string, unknown>

export const isVibeObject = (value: unknown): value is VibeObject =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

export function vibeObject(value: unknown): VibeObject {
  if (!isVibeObject(value)) {
    throw new SyntaxError('Invalid Vibe object')
  }
  return value
}

export function vibeObjects(value: unknown): VibeObject[] {
  if (value == null) {
    return []
  }
  if (!Array.isArray(value)) {
    throw new SyntaxError('Invalid Vibe list')
  }
  return value.map(vibeObject)
}

export function vibeString(value: unknown): string {
  if (typeof value !== 'string') {
    throw new SyntaxError('Invalid Vibe string')
  }
  return value
}

export function vibeNumber(value: unknown): number {
  if (value == null) {
    return 0
  }
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new SyntaxError('Invalid Vibe number')
  }
  return value
}

export type VibeRequest = (
  method: string,
  params: unknown,
  options?: { timeoutMs?: number | null }
) => Promise<unknown>

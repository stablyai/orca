import { useSystemTextScale } from './use-system-text-scale'

/** Text in a fixed spot, e.g. a tab bar's, that follows the system's text size only up to `max`. */
export function useCappedType<Type extends { fontSize: number; lineHeight: number }>(
  text: Type,
  max: number
): Type {
  const keep = Math.min(1, max / useSystemTextScale())
  return { ...text, fontSize: text.fontSize * keep, lineHeight: text.lineHeight * keep }
}
